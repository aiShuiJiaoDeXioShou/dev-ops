import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { ApiError } from '../../platform/http/errors.ts'
import { requireTeamMember, type SessionUser } from '../identity/identity.session.ts'
import { project } from '../projects/projects.tables.ts'
import { requireBotChat } from './bots.chat.access.ts'
import type { BotChatsService } from './bots.chat.service.ts'
import { botChatMember, botRoutine } from './bots.chat.tables.ts'
import { computeNextCronRun, validateTimezone } from './bots.routines.cron.ts'
import type {
  BotRoutineEventType,
  BotRoutineExecutionMode,
  BotRoutineListFilters,
  BotRoutineView,
  CreateBotRoutineInput,
  UpdateBotRoutineInput,
} from './bots.routines.schema.ts'
import { enqueueBotRun } from './bots.run-queue.repository.ts'
import { requireRunnableBot } from './bots.service.ts'
import { snapshotBotSkills } from './bots.skills.ts'
import { bot } from './bots.tables.ts'
import { redactChatContent } from './runtime/content.ts'

const DEFAULT_TIMEZONE = 'Asia/Shanghai'

function missingRoutine(): never {
  throw new ApiError(ERROR_CODES.BOT_ROUTINE_NOT_FOUND, '自动化任务不存在或不可见')
}

function toView(row: typeof botRoutine.$inferSelect, botName: string): BotRoutineView {
  if (row.trigger_kind !== 'cron' && row.trigger_kind !== 'event') {
    throw new Error('数据库中的自动化任务触发类型不合法')
  }
  if (row.execution_mode !== 'in_chat' && row.execution_mode !== 'alongside') {
    throw new Error('数据库中的自动化任务执行模式不合法')
  }
  return {
    id: row.id,
    teamId: row.team_id,
    botId: row.bot_id,
    botName,
    chatId: row.chat_id,
    name: row.name,
    prompt: row.prompt,
    triggerKind: row.trigger_kind,
    cronExpression: row.cron_expression,
    timezone: row.timezone,
    eventType: (row.event_type as BotRoutineEventType | null) ?? null,
    eventProjectId: row.event_project_id,
    executionMode: row.execution_mode as BotRoutineExecutionMode,
    enabled: row.enabled,
    nextRunAt: row.next_run_at?.toISOString() ?? null,
    lastRunAt: row.last_run_at?.toISOString() ?? null,
    lastStatus: row.last_status,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

/**
 * 创建 Bot 自动化任务（Routine）服务，支持 Cron 定时与 DevOps 平台事件触发。
 * @param db 平台数据库连接。
 * @param chats 会话服务（未显式指定 chatId 时自动打开或创建与该 Bot 的私聊）。
 * @returns Routine CRUD、启停与立即运行用例。
 */
export function createBotRoutinesService(db: Database, chats: Pick<BotChatsService, 'openDm'>) {
  async function loadView(reader: Pick<Database, 'select'>, routineId: string): Promise<BotRoutineView> {
    const [row] = await reader
      .select({
        record: botRoutine,
        botName: sql<string>`coalesce(${bot.name}, '已移除智能体')`,
      })
      .from(botRoutine)
      .leftJoin(bot, and(eq(bot.id, botRoutine.bot_id), eq(bot.team_id, botRoutine.team_id)))
      .where(eq(botRoutine.id, routineId))
    if (!row) missingRoutine()
    return toView(row.record, row.botName)
  }

  async function requireEditableRoutine(actor: SessionUser, routineId: string) {
    const [row] = await db.select().from(botRoutine).where(eq(botRoutine.id, routineId))
    if (!row) missingRoutine()
    const membership = await requireTeamMember(db, actor.id, row.team_id, ['admin', 'developer'])
    await requireBotChat(db, actor, row.chat_id)
    if (membership.role !== 'admin' && row.created_by !== actor.id) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, '仅创建者或团队管理员可修改此自动化任务')
    }
    return row
  }

  async function validateTriggerFields(
    teamId: string,
    input: {
      triggerKind: 'cron' | 'event'
      cronExpression: string | null
      timezone: string
      eventType: BotRoutineEventType | null
      eventProjectId: string | null
      enabled: boolean
    },
  ) {
    const timezone = validateTimezone(input.timezone)
    if (input.triggerKind === 'cron') {
      if (!input.cronExpression?.trim()) {
        throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, 'Cron 定时任务必须提供 cronExpression')
      }
      const nextRunAt = computeNextCronRun(input.cronExpression.trim(), timezone)
      return {
        trigger_kind: 'cron' as const,
        cron_expression: input.cronExpression.trim(),
        timezone,
        event_type: null,
        event_project_id: null,
        next_run_at: input.enabled ? nextRunAt : null,
      }
    }

    if (!input.eventType) {
      throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, '事件触发任务必须指定 eventType')
    }
    if (input.eventProjectId) {
      const [proj] = await db
        .select({ id: project.id })
        .from(project)
        .where(and(eq(project.id, input.eventProjectId), eq(project.team_id, teamId), isNull(project.deleted_at)))
      if (!proj) throw new ApiError(ERROR_CODES.NOT_FOUND, '指定的监听项目不存在')
    }
    return {
      trigger_kind: 'event' as const,
      cron_expression: null,
      timezone,
      event_type: input.eventType,
      event_project_id: input.eventProjectId,
      next_run_at: null,
    }
  }

  return {
    /** 列出当前成员可见会话中的自动化任务。 */
    async list(actor: SessionUser, teamId: string, filters: BotRoutineListFilters) {
      await requireTeamMember(db, actor.id, teamId)
      const rows = await db
        .select({
          record: botRoutine,
          botName: sql<string>`coalesce(${bot.name}, '已移除智能体')`,
        })
        .from(botRoutine)
        .innerJoin(
          botChatMember,
          and(
            eq(botChatMember.team_id, teamId),
            eq(botChatMember.chat_id, botRoutine.chat_id),
            eq(botChatMember.member_kind, 'user'),
            eq(botChatMember.member_id, actor.id),
            isNull(botChatMember.removed_at),
          ),
        )
        .leftJoin(bot, and(eq(bot.id, botRoutine.bot_id), eq(bot.team_id, teamId)))
        .where(
          and(
            eq(botRoutine.team_id, teamId),
            filters.botId ? eq(botRoutine.bot_id, filters.botId) : undefined,
            filters.chatId ? eq(botRoutine.chat_id, filters.chatId) : undefined,
          ),
        )
        .orderBy(desc(botRoutine.created_at))
        .limit(100)
      return { items: rows.map((row) => toView(row.record, row.botName)) }
    },

    /** 新建自动化任务；省略 chatId 时默认绑定当前成员与该 Bot 的私聊。 */
    async create(actor: SessionUser, teamId: string, input: CreateBotRoutineInput): Promise<BotRoutineView> {
      await requireTeamMember(db, actor.id, teamId, ['admin', 'developer'])
      const name = redactChatContent(input.name.trim())
      const prompt = redactChatContent(input.prompt.trim())
      if (!name || !prompt) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '请填写任务名称和执行指令')

      const [targetBot] = await db
        .select({ id: bot.id })
        .from(bot)
        .where(and(eq(bot.id, input.botId), eq(bot.team_id, teamId), isNull(bot.deleted_at)))
      if (!targetBot) throw new ApiError(ERROR_CODES.BOT_NOT_FOUND, 'Bot 不存在或已删除')

      let chatId = input.chatId
      if (chatId) {
        const chat = await requireBotChat(db, actor, chatId, true)
        if (chat.team_id !== teamId) throw new ApiError(ERROR_CODES.BOT_CHAT_NOT_FOUND, '会话不属于当前团队')
        const [botMember] = await db
          .select({ id: botChatMember.id })
          .from(botChatMember)
          .where(
            and(
              eq(botChatMember.chat_id, chatId),
              eq(botChatMember.member_kind, 'bot'),
              eq(botChatMember.member_id, input.botId),
              isNull(botChatMember.removed_at),
            ),
          )
        if (!botMember) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '所选 Bot 不是该会话的成员')
      } else {
        const dm = await chats.openDm(actor, teamId, input.botId)
        chatId = dm.id
      }

      const enabled = input.enabled ?? true
      const trigger = await validateTriggerFields(teamId, {
        triggerKind: input.triggerKind,
        cronExpression: input.cronExpression ?? null,
        timezone: input.timezone ?? DEFAULT_TIMEZONE,
        eventType: input.eventType ?? null,
        eventProjectId: input.eventProjectId ?? null,
        enabled,
      })

      const [created] = await db
        .insert(botRoutine)
        .values({
          team_id: teamId,
          bot_id: input.botId,
          chat_id: chatId,
          name,
          prompt,
          ...trigger,
          execution_mode: input.executionMode ?? 'in_chat',
          enabled,
          created_by: actor.id,
        })
        .returning()
      if (!created) throw new Error('未能创建自动化任务')
      return loadView(db, created.id)
    },

    /** 更新自动化任务配置并重新计算下次触发时间。 */
    async update(actor: SessionUser, routineId: string, input: UpdateBotRoutineInput): Promise<BotRoutineView> {
      const current = await requireEditableRoutine(actor, routineId)
      const name = input.name === undefined ? current.name : redactChatContent(input.name.trim())
      const prompt = input.prompt === undefined ? current.prompt : redactChatContent(input.prompt.trim())
      if (!name || !prompt) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '任务名称和指令不能为空')

      const nextTriggerKind = input.triggerKind ?? (current.trigger_kind as 'cron' | 'event')
      const nextEnabled = input.enabled ?? current.enabled
      const trigger = await validateTriggerFields(current.team_id, {
        triggerKind: nextTriggerKind,
        cronExpression:
          input.cronExpression === undefined
            ? nextTriggerKind === 'cron'
              ? current.cron_expression
              : null
            : input.cronExpression,
        timezone: input.timezone ?? current.timezone,
        eventType:
          input.eventType === undefined
            ? nextTriggerKind === 'event'
              ? (current.event_type as BotRoutineEventType | null)
              : null
            : input.eventType,
        eventProjectId:
          input.eventProjectId === undefined
            ? nextTriggerKind === 'event'
              ? current.event_project_id
              : null
            : input.eventProjectId,
        enabled: nextEnabled,
      })

      await db
        .update(botRoutine)
        .set({
          name,
          prompt,
          ...trigger,
          execution_mode: input.executionMode ?? current.execution_mode,
          enabled: nextEnabled,
          updated_at: sql`clock_timestamp()`,
        })
        .where(eq(botRoutine.id, current.id))
      return loadView(db, current.id)
    },

    /** 启用或暂停自动化任务。 */
    async toggle(actor: SessionUser, routineId: string, enabled: boolean): Promise<BotRoutineView> {
      const current = await requireEditableRoutine(actor, routineId)
      const nextRunAt =
        enabled && current.trigger_kind === 'cron' && current.cron_expression
          ? computeNextCronRun(current.cron_expression, current.timezone)
          : null
      await db
        .update(botRoutine)
        .set({
          enabled,
          next_run_at: nextRunAt,
          updated_at: sql`clock_timestamp()`,
        })
        .where(eq(botRoutine.id, current.id))
      return loadView(db, current.id)
    },

    /** 立即手动执行一次自动化任务。 */
    async runNow(actor: SessionUser, routineId: string) {
      const current = await requireEditableRoutine(actor, routineId)
      return db.transaction(async (tx) => {
        await requireRunnableBot(tx, current.team_id, current.bot_id, { allowOffline: true })
        const skillVersions = await snapshotBotSkills(tx, current.team_id, current.bot_id)
        const runMode = current.execution_mode === 'alongside' ? 'routine_alongside' : 'routine_in_chat'
        const run = await enqueueBotRun(tx, {
          teamId: current.team_id,
          chatId: current.chat_id,
          botId: current.bot_id,
          triggerUserId: actor.id,
          routineId: current.id,
          runMode,
          configSnapshot: {
            skillVersions,
            routineName: current.name,
            routinePrompt: current.prompt,
            triggerKind: current.trigger_kind,
            manualTrigger: true,
          },
        })
        return { routineId: current.id, runId: run.id, chatId: current.chat_id }
      })
    },

    /** 删除自动化任务。 */
    async remove(actor: SessionUser, routineId: string) {
      const current = await requireEditableRoutine(actor, routineId)
      await db.delete(botRoutine).where(eq(botRoutine.id, current.id))
      return { routineId: current.id, removed: true as const }
    },
  }
}

export type BotRoutinesService = ReturnType<typeof createBotRoutinesService>
