import { and, asc, count, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { isUniqueViolation } from '../../platform/database/errors.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { ApiError } from '../../platform/http/errors.ts'
import { bindAttachments, type AttachmentBindingPolicy } from '../attachments/attachments.binding.ts'
import { requireTeamMember, type SessionUser } from '../identity/identity.session.ts'
import { authUser, teamMember } from '../identity/identity.tables.ts'
import { isBotBudgetExhausted } from './bots.budget-read.ts'
import { lockWritableBotChat, requireBotChat } from './bots.chat.access.ts'
import { appendChatRow, chatRowPreview, hydrateChatRowViews } from './bots.chat.rows.ts'
import type {
  BotChatListFilters,
  BotChatRowsQuery,
  ChatMemberChangeInput,
  CreateGroupChatInput,
  SendChatMessageInput,
  UpdateGroupChatInput,
} from './bots.chat.schema.ts'
import { botApproval, botChat, botChatMember, botChatRow, botRoutine } from './bots.chat.tables.ts'
import { requireBotPromptTemplate } from './bots.prompt-templates.ts'
import { enqueueBotRun, stopRunsForChat, stopSingleBotRun } from './bots.run-queue.repository.ts'
import { botWorkerOnline, requireRunnableBot, runnableBotIds } from './bots.service.ts'
import { readBotSkillCandidates, snapshotBotSkills } from './bots.skills.ts'
import { notifyBotStream } from './bots.stream.ts'
import { bot, botModelCatalog, botModelConnection, botRun } from './bots.tables.ts'
import { botAvailability } from './bots.view.ts'
import { credential } from '../configuration/configuration.tables.ts'
import { redactChatContent } from './runtime/content.ts'

const DEFAULT_ROW_LIMIT = 80

async function loadBotStatuses(db: Pick<Database, 'select'>, teamId: string, botIds: string[]) {
  if (botIds.length === 0)
    return new Map<string, { name: string; avatarKey: string | null; responsibility: string; availability: string }>()
  const rows = await db
    .select({
      record: bot,
      connectionStatus: sql<string | null>`case
        when ${botModelConnection.auth_type} = 'api_key' and ${credential.id} is null then 'disabled'
        when ${botModelConnection.auth_type} = 'oauth' and ${botModelConnection.oauth_secret} is null then 'disabled'
        else ${botModelConnection.status} end`,
      hasModel: sql<boolean>`${botModelCatalog.id} is not null`,
      workerOnline: botWorkerOnline(),
    })
    .from(bot)
    .leftJoin(
      botModelConnection,
      and(eq(botModelConnection.id, bot.model_connection_id), eq(botModelConnection.team_id, bot.team_id)),
    )
    .leftJoin(
      credential,
      and(
        eq(credential.id, botModelConnection.credential_id),
        eq(credential.team_id, bot.team_id),
        eq(credential.kind, 'model_api_key'),
        eq(credential.status, 'active'),
        or(isNull(credential.expires_at), gt(credential.expires_at, sql`clock_timestamp()`)),
      ),
    )
    .leftJoin(
      botModelCatalog,
      and(
        eq(botModelCatalog.provider_id, botModelConnection.provider_id),
        eq(botModelCatalog.model_id, bot.model_id),
        sql`${botModelConnection.auth_type} = any(${botModelCatalog.auth_types})`,
      ),
    )
    .where(and(eq(bot.team_id, teamId), inArray(bot.id, botIds)))

  return new Map(
    rows.map((row) => [
      row.record.id,
      {
        name: row.record.name,
        avatarKey: row.record.avatar_key,
        responsibility: row.record.responsibility,
        availability: botAvailability({
          record: row.record,
          ownerName: null,
          connectionName: null,
          connectionStatus: row.connectionStatus,
          hasModel: row.hasModel,
          workerOnline: row.workerOnline,
          lastActiveAt: null,
        }),
      },
    ]),
  )
}

/**
 * 创建云端 GrokBot 会话服务（私聊、群聊、单一事实源记录行、开启新上下文与停止运行）。
 * @param db 平台数据库连接。
 * @param attachmentPolicy 附件绑定策略。
 * @returns 完整会话读写用例集合。
 */
export function createBotChatsService(db: Database, attachmentPolicy: AttachmentBindingPolicy) {
  async function getDetail(actor: SessionUser, chatId: string) {
    const chat = await requireBotChat(db, actor, chatId)
    const membersRaw = await db
      .select()
      .from(botChatMember)
      .where(
        and(
          eq(botChatMember.team_id, chat.team_id),
          eq(botChatMember.chat_id, chat.id),
          isNull(botChatMember.removed_at),
        ),
      )
      .orderBy(asc(botChatMember.created_at), asc(botChatMember.id))

    const userIds = membersRaw.filter((m) => m.member_kind === 'user').map((m) => m.member_id)
    const botIds = membersRaw.filter((m) => m.member_kind === 'bot').map((m) => m.member_id)

    const [users, botStatusMap, activeRunsRaw, pendingApprovals, routines, runnableIds] = await Promise.all([
      userIds.length
        ? db
            .select({ id: authUser.id, name: authUser.name, avatar: authUser.image })
            .from(authUser)
            .where(inArray(authUser.id, userIds))
        : [],
      loadBotStatuses(db, chat.team_id, botIds),
      db
        .select({
          id: botRun.id,
          botId: botRun.bot_id,
          botName: sql<string>`coalesce(${bot.name}, '已移除智能体')`,
          runMode: botRun.run_mode,
          parentRunId: botRun.parent_run_id,
          subagentLabel: botRun.subagent_label,
          subagentGoal: botRun.subagent_goal,
          routineId: botRun.routine_id,
          status: botRun.status,
          startedAt: botRun.started_at,
          createdAt: botRun.created_at,
        })
        .from(botRun)
        .leftJoin(bot, and(eq(bot.id, botRun.bot_id), eq(bot.team_id, botRun.team_id)))
        .where(
          and(
            eq(botRun.team_id, chat.team_id),
            eq(botRun.chat_id, chat.id),
            inArray(botRun.status, ['queued', 'running', 'waiting_approval']),
          ),
        )
        .orderBy(asc(botRun.created_at)),
      db
        .select({ total: count() })
        .from(botApproval)
        .where(
          and(
            eq(botApproval.team_id, chat.team_id),
            eq(botApproval.chat_id, chat.id),
            eq(botApproval.status, 'pending'),
          ),
        ),
      db
        .select({ total: count() })
        .from(botRoutine)
        .where(and(eq(botRoutine.team_id, chat.team_id), eq(botRoutine.chat_id, chat.id))),
      runnableBotIds(db, chat.team_id, botIds),
    ])

    const skillCandidates = await readBotSkillCandidates(db, chat.team_id, runnableIds)
    const userMap = new Map(users.map((u) => [u.id, u]))

    const members = membersRaw.map((member) => {
      if (member.member_kind === 'user') {
        const user = userMap.get(member.member_id)
        return {
          memberKind: 'user' as const,
          memberId: member.member_id,
          name: user?.name ?? '已移除成员',
          avatar: user?.avatar ?? null,
          joinedAt: member.created_at.toISOString(),
        }
      }
      const info = botStatusMap.get(member.member_id)
      return {
        memberKind: 'bot' as const,
        memberId: member.member_id,
        name: info?.name ?? '已移除智能体',
        avatar: info?.avatarKey ?? null,
        responsibility: info?.responsibility ?? null,
        botAvailability: info?.availability ?? 'disabled',
        joinedAt: member.created_at.toISOString(),
      }
    })

    const displayName =
      chat.kind === 'dm' ? (botStatusMap.get(chat.bot_id ?? '')?.name ?? chat.name) || '智能体私聊' : chat.name

    return {
      id: chat.id,
      teamId: chat.team_id,
      kind: chat.kind as 'dm' | 'group',
      name: displayName,
      instructions: chat.instructions,
      botId: chat.bot_id,
      ownerUserId: chat.owner_user_id,
      generation: chat.generation,
      lastRowAt: chat.last_row_at?.toISOString() ?? null,
      archivedAt: chat.archived_at?.toISOString() ?? null,
      createdAt: chat.created_at.toISOString(),
      canWrite: chat.actorRole !== 'viewer' && chat.archived_at === null,
      canManageGroup: chat.kind === 'group' && (chat.actorRole === 'admin' || chat.created_by === actor.id),
      members,
      activeRuns: activeRunsRaw.map((run) => ({
        id: run.id,
        botId: run.botId,
        botName: run.botName,
        runMode: run.runMode as 'chat' | 'subagent' | 'routine_in_chat' | 'routine_alongside',
        parentRunId: run.parentRunId,
        subagentLabel: run.subagentLabel,
        subagentGoal: run.subagentGoal,
        routineId: run.routineId,
        status: run.status as 'queued' | 'running' | 'waiting_approval',
        startedAt: run.startedAt?.toISOString() ?? null,
        createdAt: run.createdAt.toISOString(),
      })),
      pendingApprovalCount: pendingApprovals[0]?.total ?? 0,
      routineCount: routines[0]?.total ?? 0,
      skillCandidates,
    }
  }

  return {
    /** 列出当前成员可见的 DM 与群聊，附带最近预览、待审批数与活跃运行数。 */
    async list(actor: SessionUser, teamId: string, filters: BotChatListFilters) {
      await requireTeamMember(db, actor.id, teamId)
      const chats = await db
        .select({ chat: botChat })
        .from(botChatMember)
        .innerJoin(
          botChat,
          and(
            eq(botChat.id, botChatMember.chat_id),
            eq(botChat.team_id, teamId),
            isNull(botChat.deleted_at),
            filters.includeArchived ? undefined : isNull(botChat.archived_at),
          ),
        )
        .where(
          and(
            eq(botChatMember.team_id, teamId),
            eq(botChatMember.member_kind, 'user'),
            eq(botChatMember.member_id, actor.id),
            isNull(botChatMember.removed_at),
          ),
        )
        .orderBy(desc(sql`coalesce(${botChat.last_row_at}, ${botChat.created_at})`), desc(botChat.id))
        .limit(100)

      if (chats.length === 0) return { items: [], totalPendingApprovals: 0 }

      const chatIds = chats.map(({ chat }) => chat.id)
      const dmBotIds = [
        ...new Set(chats.map(({ chat }) => chat.bot_id).filter((id): id is string => typeof id === 'string')),
      ]

      const [botMap, latestRows, pendingCounts, activeRunCounts, memberCounts] = await Promise.all([
        loadBotStatuses(db, teamId, dmBotIds),
        db
          .selectDistinctOn([botChatRow.chat_id], {
            chatId: botChatRow.chat_id,
            kind: botChatRow.kind,
            body: botChatRow.body,
          })
          .from(botChatRow)
          .where(and(eq(botChatRow.team_id, teamId), inArray(botChatRow.chat_id, chatIds)))
          .orderBy(botChatRow.chat_id, desc(botChatRow.seq)),
        db
          .select({ chatId: botApproval.chat_id, total: count() })
          .from(botApproval)
          .where(
            and(
              eq(botApproval.team_id, teamId),
              inArray(botApproval.chat_id, chatIds),
              eq(botApproval.status, 'pending'),
            ),
          )
          .groupBy(botApproval.chat_id),
        db
          .select({ chatId: botRun.chat_id, total: count() })
          .from(botRun)
          .where(
            and(
              eq(botRun.team_id, teamId),
              inArray(botRun.chat_id, chatIds),
              inArray(botRun.status, ['queued', 'running']),
            ),
          )
          .groupBy(botRun.chat_id),
        db
          .select({ chatId: botChatMember.chat_id, total: count() })
          .from(botChatMember)
          .where(
            and(
              eq(botChatMember.team_id, teamId),
              inArray(botChatMember.chat_id, chatIds),
              isNull(botChatMember.removed_at),
            ),
          )
          .groupBy(botChatMember.chat_id),
      ])

      const previewByChat = new Map(latestRows.map((row) => [row.chatId, chatRowPreview(row)]))
      const pendingByChat = new Map(pendingCounts.map((row) => [row.chatId, row.total]))
      const activeRunsByChat = new Map(activeRunCounts.map((row) => [row.chatId, row.total]))
      const memberCountByChat = new Map(memberCounts.map((row) => [row.chatId, row.total]))

      const search = filters.query?.trim().toLowerCase() ?? ''
      let totalPendingApprovals = 0

      const items = chats
        .map(({ chat }) => {
          const botInfo = chat.bot_id ? botMap.get(chat.bot_id) : undefined
          const displayName = chat.kind === 'dm' ? (botInfo?.name ?? '已移除智能体') : chat.name
          const pendingApprovalCount = pendingByChat.get(chat.id) ?? 0
          totalPendingApprovals += pendingApprovalCount
          return {
            id: chat.id,
            teamId: chat.team_id,
            kind: chat.kind as 'dm' | 'group',
            name: displayName,
            botId: chat.bot_id,
            botName: botInfo?.name ?? null,
            botAvatarKey: botInfo?.avatarKey ?? null,
            botResponsibility: botInfo?.responsibility ?? null,
            botAvailability: botInfo?.availability ?? null,
            generation: chat.generation,
            preview: previewByChat.get(chat.id) ?? '',
            lastRowAt: chat.last_row_at?.toISOString() ?? null,
            archivedAt: chat.archived_at?.toISOString() ?? null,
            pendingApprovalCount,
            activeRunCount: activeRunsByChat.get(chat.id) ?? 0,
            memberCount: memberCountByChat.get(chat.id) ?? 0,
            createdAt: chat.created_at.toISOString(),
          }
        })
        .filter((item) => {
          if (!search) return true
          return (
            item.name.toLowerCase().includes(search) ||
            item.preview.toLowerCase().includes(search) ||
            (item.botResponsibility?.toLowerCase().includes(search) ?? false)
          )
        })

      return { items, totalPendingApprovals }
    },

    /** 获取或创建当前成员与指定 Bot 的唯一长期私聊（DM），不会产生重复线程或分叉。 */
    async openDm(actor: SessionUser, teamId: string, botId: string) {
      await requireTeamMember(db, actor.id, teamId)
      const [targetBot] = await db
        .select({ id: bot.id, name: bot.name })
        .from(bot)
        .where(and(eq(bot.id, botId), eq(bot.team_id, teamId), isNull(bot.deleted_at)))
      if (!targetBot) throw new ApiError(ERROR_CODES.BOT_NOT_FOUND, 'Bot 不存在或已删除')

      const findExisting = async () => {
        const [existing] = await db
          .select({ id: botChat.id })
          .from(botChat)
          .where(
            and(
              eq(botChat.team_id, teamId),
              eq(botChat.kind, 'dm'),
              eq(botChat.owner_user_id, actor.id),
              eq(botChat.bot_id, botId),
              isNull(botChat.deleted_at),
            ),
          )
        return existing?.id
      }

      let chatId = await findExisting()
      if (!chatId) {
        try {
          chatId = await db.transaction(async (tx) => {
            const [created] = await tx
              .insert(botChat)
              .values({
                team_id: teamId,
                kind: 'dm',
                name: '',
                bot_id: botId,
                owner_user_id: actor.id,
                created_by: actor.id,
              })
              .returning({ id: botChat.id })
            if (!created) throw new Error('未能创建私聊会话')
            await tx.insert(botChatMember).values([
              {
                team_id: teamId,
                chat_id: created.id,
                member_kind: 'user',
                member_id: actor.id,
                added_by: actor.id,
              },
              {
                team_id: teamId,
                chat_id: created.id,
                member_kind: 'bot',
                member_id: botId,
                added_by: actor.id,
              },
            ])
            await notifyBotStream(tx, { type: 'chat', teamId, chatId: created.id })
            return created.id
          })
        } catch (error) {
          if (isUniqueViolation(error)) {
            chatId = await findExisting()
          } else {
            throw error
          }
        }
      }
      if (!chatId) throw new Error('未能打开私聊会话')
      return getDetail(actor, chatId)
    },

    /** 创建多人与多 Bot 协作群聊。 */
    async createGroup(actor: SessionUser, teamId: string, input: CreateGroupChatInput) {
      await requireTeamMember(db, actor.id, teamId, ['admin', 'developer'])
      const name = redactChatContent(input.name.trim())
      if (!name) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '请填写群聊名称')
      const instructions = redactChatContent((input.instructions ?? '').trim())
      const userIds = [...new Set([actor.id, ...(input.memberUserIds ?? [])])]
      const botIds = [...new Set(input.botIds)]
      if (input.defaultBotId && !botIds.includes(input.defaultBotId)) {
        throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '默认负责人 Bot 必须属于群聊成员')
      }

      const chatId = await db.transaction(async (tx) => {
        const validUsers = await tx
          .select({ id: teamMember.user_id })
          .from(teamMember)
          .where(
            and(eq(teamMember.team_id, teamId), eq(teamMember.status, 'active'), inArray(teamMember.user_id, userIds)),
          )
        if (validUsers.length !== userIds.length) {
          throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '群聊成员必须是团队中的有效成员')
        }
        const validBots = await tx
          .select({ id: bot.id })
          .from(bot)
          .where(and(eq(bot.team_id, teamId), isNull(bot.deleted_at), inArray(bot.id, botIds)))
        if (validBots.length !== botIds.length) {
          throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '所选智能体不存在或已删除')
        }

        const [created] = await tx
          .insert(botChat)
          .values({
            team_id: teamId,
            kind: 'group',
            name,
            instructions,
            bot_id: input.defaultBotId ?? (botIds.length === 1 ? (botIds[0] ?? null) : null),
            owner_user_id: null,
            created_by: actor.id,
          })
          .returning({ id: botChat.id })
        if (!created) throw new Error('未能创建群聊')

        await tx.insert(botChatMember).values([
          ...userIds.map((uid) => ({
            team_id: teamId,
            chat_id: created.id,
            member_kind: 'user',
            member_id: uid,
            added_by: actor.id,
          })),
          ...botIds.map((bid) => ({
            team_id: teamId,
            chat_id: created.id,
            member_kind: 'bot',
            member_id: bid,
            added_by: actor.id,
          })),
        ])
        await notifyBotStream(tx, { type: 'chat', teamId, chatId: created.id })
        return created.id
      })

      return getDetail(actor, chatId)
    },

    /** 读取会话详情、成员、运行状态与技能候选。 */
    get: getDetail,

    /** 更新群聊名称、协作说明或默认响应 Bot。 */
    async updateGroup(actor: SessionUser, chatId: string, input: UpdateGroupChatInput) {
      await db.transaction(async (tx) => {
        const chat = await lockWritableBotChat(tx, actor, chatId)
        if (chat.kind !== 'group') throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '仅群聊支持修改名称与说明')
        if (chat.actorRole !== 'admin' && chat.created_by !== actor.id) {
          throw new ApiError(ERROR_CODES.FORBIDDEN, '仅群主或团队管理员可修改群聊设置')
        }

        const updates: Partial<typeof botChat.$inferInsert> = { updated_at: new Date() }
        if (input.name !== undefined) {
          const name = redactChatContent(input.name.trim())
          if (!name) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '群聊名称不能为空')
          updates.name = name
        }
        if (input.instructions !== undefined) {
          updates.instructions = redactChatContent(input.instructions.trim())
        }
        if (input.defaultBotId !== undefined) {
          if (input.defaultBotId !== null) {
            const [member] = await tx
              .select({ id: botChatMember.id })
              .from(botChatMember)
              .where(
                and(
                  eq(botChatMember.chat_id, chat.id),
                  eq(botChatMember.member_kind, 'bot'),
                  eq(botChatMember.member_id, input.defaultBotId),
                  isNull(botChatMember.removed_at),
                ),
              )
            if (!member) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '默认负责人必须是当前群聊中的 Bot')
          }
          updates.bot_id = input.defaultBotId
        }
        await tx.update(botChat).set(updates).where(eq(botChat.id, chat.id))
        await notifyBotStream(tx, { type: 'chat', teamId: chat.team_id, chatId: chat.id })
      })
      return getDetail(actor, chatId)
    },

    /** 向群聊添加成员或智能体。 */
    async addMember(actor: SessionUser, chatId: string, input: ChatMemberChangeInput) {
      await db.transaction(async (tx) => {
        const chat = await lockWritableBotChat(tx, actor, chatId)
        if (chat.kind !== 'group') throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '私聊不支持调整成员')
        if (chat.actorRole !== 'admin' && chat.created_by !== actor.id) {
          throw new ApiError(ERROR_CODES.FORBIDDEN, '仅群主或团队管理员可调整群成员')
        }
        if (input.memberKind === 'user') {
          const [member] = await tx
            .select({ id: teamMember.id })
            .from(teamMember)
            .where(
              and(
                eq(teamMember.team_id, chat.team_id),
                eq(teamMember.user_id, input.memberId),
                eq(teamMember.status, 'active'),
              ),
            )
          if (!member) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '目标成员不属于当前团队')
        } else {
          const [targetBot] = await tx
            .select({ id: bot.id })
            .from(bot)
            .where(and(eq(bot.team_id, chat.team_id), eq(bot.id, input.memberId), isNull(bot.deleted_at)))
          if (!targetBot) throw new ApiError(ERROR_CODES.BOT_NOT_FOUND, '目标 Bot 不存在或已删除')
        }
        const [exists] = await tx
          .select({ id: botChatMember.id })
          .from(botChatMember)
          .where(
            and(
              eq(botChatMember.chat_id, chat.id),
              eq(botChatMember.member_kind, input.memberKind),
              eq(botChatMember.member_id, input.memberId),
              isNull(botChatMember.removed_at),
            ),
          )
        if (!exists) {
          await tx.insert(botChatMember).values({
            team_id: chat.team_id,
            chat_id: chat.id,
            member_kind: input.memberKind,
            member_id: input.memberId,
            added_by: actor.id,
          })
          await notifyBotStream(tx, { type: 'chat', teamId: chat.team_id, chatId: chat.id })
        }
      })
      return getDetail(actor, chatId)
    },

    /** 从群聊移出成员或智能体（群聊至少保留一位成员与一位智能体）。 */
    async removeMember(actor: SessionUser, chatId: string, input: ChatMemberChangeInput) {
      await db.transaction(async (tx) => {
        const chat = await lockWritableBotChat(tx, actor, chatId)
        if (chat.kind !== 'group') throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '私聊不支持移出成员')
        const isSelfLeave = input.memberKind === 'user' && input.memberId === actor.id
        if (!isSelfLeave && chat.actorRole !== 'admin' && chat.created_by !== actor.id) {
          throw new ApiError(ERROR_CODES.FORBIDDEN, '仅群主或团队管理员可移出其他成员')
        }

        const peers = await tx
          .select({ id: botChatMember.id, memberId: botChatMember.member_id })
          .from(botChatMember)
          .where(
            and(
              eq(botChatMember.chat_id, chat.id),
              eq(botChatMember.member_kind, input.memberKind),
              isNull(botChatMember.removed_at),
            ),
          )
        const target = peers.find((p) => p.memberId === input.memberId)
        if (!target) return
        if (peers.length <= 1) {
          throw new ApiError(
            ERROR_CODES.PRECONDITION_FAILED,
            input.memberKind === 'bot' ? '群聊至少保留一位智能体' : '群聊至少保留一位成员',
          )
        }
        await tx
          .update(botChatMember)
          .set({ removed_at: sql`clock_timestamp()`, updated_at: sql`clock_timestamp()` })
          .where(eq(botChatMember.id, target.id))
        if (input.memberKind === 'bot' && chat.bot_id === input.memberId) {
          const fallbackBot = peers.find((p) => p.memberId !== input.memberId)?.memberId ?? null
          await tx
            .update(botChat)
            .set({ bot_id: fallbackBot, updated_at: sql`clock_timestamp()` })
            .where(eq(botChat.id, chat.id))
        }
        await notifyBotStream(tx, { type: 'chat', teamId: chat.team_id, chatId: chat.id })
      })
      return getDetail(actor, chatId)
    },

    /** 开启新上下文：递增 generation、清空压缩摘要并写入分割线，不分裂侧边栏会话。 */
    async newContext(actor: SessionUser, chatId: string) {
      const result = await db.transaction(async (tx) => {
        const chat = await lockWritableBotChat(tx, actor, chatId)
        const nextGeneration = chat.generation + 1
        await tx
          .update(botChat)
          .set({
            generation: nextGeneration,
            compaction_summary: null,
            compacted_up_to_seq: 0,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botChat.id, chat.id))

        const divider = await appendChatRow(tx, {
          teamId: chat.team_id,
          chatId: chat.id,
          generation: nextGeneration,
          kind: 'divider',
          speakerKind: 'system',
          body: {
            reason: 'new_context',
            label: '已开启新上下文，以上历史仅保留供查阅，不再送入模型',
            triggeredByName: actor.name,
          },
        })
        await notifyBotStream(tx, { type: 'chat', teamId: chat.team_id, chatId: chat.id })
        const [view] = await hydrateChatRowViews(tx, chat.team_id, [divider])
        if (!view) throw new Error('未能读取分割线记录行')
        return { chatId: chat.id, generation: nextGeneration, dividerRow: view }
      })
      return result
    },

    /** 归档或取消归档群聊。 */
    async setArchived(actor: SessionUser, chatId: string, archived: boolean) {
      await db.transaction(async (tx) => {
        const chat = await requireBotChat(tx, actor, chatId)
        if (chat.kind !== 'group') throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '私聊长期保留，不支持归档')
        if (chat.actorRole !== 'admin' && chat.created_by !== actor.id) {
          throw new ApiError(ERROR_CODES.FORBIDDEN, '仅群主或团队管理员可归档或恢复群聊')
        }
        await tx
          .update(botChat)
          .set({
            archived_at: archived ? sql`clock_timestamp()` : null,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botChat.id, chat.id))
        if (archived) {
          await stopRunsForChat(tx, chat.team_id, chat.id)
          await tx
            .update(botRoutine)
            .set({ enabled: false, updated_at: sql`clock_timestamp()` })
            .where(and(eq(botRoutine.team_id, chat.team_id), eq(botRoutine.chat_id, chat.id)))
        }
        await notifyBotStream(tx, { type: 'chat', teamId: chat.team_id, chatId: chat.id })
      })
      return getDetail(actor, chatId)
    },

    /** 软删除群聊：停止在途运行与关联定时任务，并从会话列表隐藏。 */
    async removeGroup(actor: SessionUser, chatId: string) {
      await db.transaction(async (tx) => {
        const chat = await requireBotChat(tx, actor, chatId)
        if (chat.kind !== 'group') {
          throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '私聊与智能体一对一绑定，可通过「新上下文」清空对话记忆')
        }
        if (chat.actorRole !== 'admin' && chat.created_by !== actor.id) {
          throw new ApiError(ERROR_CODES.FORBIDDEN, '仅群主或团队管理员可删除群聊')
        }
        await stopRunsForChat(tx, chat.team_id, chat.id)
        await tx
          .update(botRoutine)
          .set({ enabled: false, updated_at: sql`clock_timestamp()` })
          .where(and(eq(botRoutine.team_id, chat.team_id), eq(botRoutine.chat_id, chat.id)))
        await tx
          .update(botChat)
          .set({ deleted_at: sql`clock_timestamp()`, updated_at: sql`clock_timestamp()` })
          .where(eq(botChat.id, chat.id))
        await notifyBotStream(tx, { type: 'chat', teamId: chat.team_id, chatId: chat.id })
      })
      return { chatId, removed: true as const }
    },

    /** 分页或按 updated_seq 增量拉取单一事实源会话记录行。 */
    async listRows(actor: SessionUser, chatId: string, query: BotChatRowsQuery) {
      const chat = await requireBotChat(db, actor, chatId)
      const limit = query.limit ?? DEFAULT_ROW_LIMIT

      if (query.afterUpdatedSeq !== undefined) {
        const rows = await db
          .select()
          .from(botChatRow)
          .where(
            and(
              eq(botChatRow.team_id, chat.team_id),
              eq(botChatRow.chat_id, chat.id),
              gt(botChatRow.updated_seq, query.afterUpdatedSeq),
            ),
          )
          .orderBy(asc(botChatRow.updated_seq), asc(botChatRow.seq))
          .limit(limit + 1)
        const visible = rows.slice(0, limit)
        const items = await hydrateChatRowViews(db, chat.team_id, visible)
        const latestUpdatedSeq = visible.reduce((max, row) => Math.max(max, row.updated_seq), query.afterUpdatedSeq)
        return { items, hasMore: rows.length > limit, latestUpdatedSeq }
      }

      const rowsDesc = await db
        .select()
        .from(botChatRow)
        .where(
          and(
            eq(botChatRow.team_id, chat.team_id),
            eq(botChatRow.chat_id, chat.id),
            query.beforeSeq ? lt(botChatRow.seq, query.beforeSeq) : undefined,
          ),
        )
        .orderBy(desc(botChatRow.seq))
        .limit(limit + 1)
      const hasMore = rowsDesc.length > limit
      const visible = rowsDesc.slice(0, limit).reverse()
      const items = await hydrateChatRowViews(db, chat.team_id, visible)
      const latestUpdatedSeq = visible.reduce((max, row) => Math.max(max, row.updated_seq), 0)
      return { items, hasMore, latestUpdatedSeq }
    },

    /** 发送用户消息并入队目标 Bot 运行；支持附件、提示模板、@提及与幂等去重。 */
    async sendMessage(actor: SessionUser, chatId: string, input: SendChatMessageInput) {
      const trimmedText = redactChatContent(input.text.trim())
      const attachmentIds = input.attachmentIds ?? []
      if (!trimmedText && attachmentIds.length === 0 && !input.promptTemplateId) {
        throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '请输入消息内容或添加附件')
      }

      return db.transaction(async (tx) => {
        const chat = await lockWritableBotChat(tx, actor, chatId)

        // 按 clientRequestId 幂等去重
        if (input.clientRequestId) {
          const [existing] = await tx
            .select()
            .from(botChatRow)
            .where(and(eq(botChatRow.chat_id, chat.id), eq(botChatRow.client_request_id, input.clientRequestId)))
          if (existing) {
            const [existingView] = await hydrateChatRowViews(tx, chat.team_id, [existing])
            const linkedRuns = await tx
              .select({ id: botRun.id })
              .from(botRun)
              .where(eq(botRun.trigger_row_id, existing.id))
            if (!existingView) throw new Error('未能读取既有消息行')
            return { row: existingView, enqueuedRunIds: linkedRuns.map((r) => r.id) }
          }
        }

        // 读取可选提示模板
        let templateInfo: { id: string; name: string; body: string } | null = null
        if (input.promptTemplateId) {
          templateInfo = await requireBotPromptTemplate(tx, chat.team_id, input.promptTemplateId)
        }

        // 解析群聊/私聊的响应目标 Bot 列表
        const chatBots = await tx
          .select({ botId: botChatMember.member_id, botName: bot.name })
          .from(botChatMember)
          .innerJoin(
            bot,
            and(eq(bot.id, botChatMember.member_id), eq(bot.team_id, chat.team_id), isNull(bot.deleted_at)),
          )
          .where(
            and(
              eq(botChatMember.chat_id, chat.id),
              eq(botChatMember.member_kind, 'bot'),
              isNull(botChatMember.removed_at),
            ),
          )
        const chatBotMap = new Map(chatBots.map((b) => [b.botId, b.botName]))

        let targetBotIds: string[] = []
        if (chat.kind === 'dm') {
          if (!chat.bot_id || !chatBotMap.has(chat.bot_id)) {
            throw new ApiError(ERROR_CODES.BOT_NOT_FOUND, '该私聊对应的智能体已删除')
          }
          targetBotIds = [chat.bot_id]
        } else {
          const explicitMentions = (input.mentionBotIds ?? []).filter((id) => chatBotMap.has(id))
          if (explicitMentions.length > 0) {
            targetBotIds = [...new Set(explicitMentions)]
          } else {
            // 扫描正文中的 @BotName 提及
            const matchedByName = chatBots.filter((b) => trimmedText.includes(`@${b.botName}`)).map((b) => b.botId)
            if (matchedByName.length > 0) {
              targetBotIds = [...new Set(matchedByName)]
            } else if (chat.bot_id && chatBotMap.has(chat.bot_id)) {
              targetBotIds = [chat.bot_id]
            } else if (chatBots.length === 1 && chatBots[0]) {
              targetBotIds = [chatBots[0].botId]
            }
          }
        }

        // 提前校验所有待触发 Bot 可运行（允许执行进程暂离线时排队）及团队月度预算
        if (targetBotIds.length > 0 && (await isBotBudgetExhausted(tx, chat.team_id))) {
          throw new ApiError(ERROR_CODES.BOT_BUDGET_EXHAUSTED, '当前团队本月 Bot 费用预算已用尽，请联系管理员调整预算')
        }
        for (const botId of targetBotIds) {
          await requireRunnableBot(tx, chat.team_id, botId, { allowOffline: true })
        }

        const mentions = targetBotIds.map((botId) => ({
          kind: 'bot' as const,
          id: botId,
          name: chatBotMap.get(botId) ?? '智能体',
        }))

        const composedText = templateInfo
          ? trimmedText
            ? `${templateInfo.body}\n\n${trimmedText}`
            : templateInfo.body
          : trimmedText

        // 先插入用户消息行，再把临时附件绑定到该行并写回附件摘要
        const row = await appendChatRow(tx, {
          teamId: chat.team_id,
          chatId: chat.id,
          generation: chat.generation,
          kind: 'user_message',
          speakerKind: 'user',
          speakerId: actor.id,
          clientRequestId: input.clientRequestId ?? null,
          body: {
            text: composedText,
            ...(mentions.length > 0 ? { mentions } : {}),
            ...(templateInfo ? { promptTemplateId: templateInfo.id, promptTemplateName: templateInfo.name } : {}),
          },
        })

        let finalRow = row
        if (attachmentIds.length > 0) {
          const bound = await bindAttachments(tx, {
            teamId: chat.team_id,
            conversationId: chat.id,
            targetType: 'bot_message',
            targetId: row.id,
            attachmentIds,
            actor: { userId: actor.id },
            policy: attachmentPolicy,
          })
          const attachments = bound.map((item) => ({
            id: item.id,
            fileName: item.file_name,
            sizeBytes: item.size_bytes,
            contentType: item.content_type,
          }))
          const [updated] = await tx
            .update(botChatRow)
            .set({
              body: {
                ...(row.body as Record<string, unknown>),
                attachments,
              },
              updated_seq: sql`nextval('app.bot_chat_row_updated_seq')`,
              updated_at: sql`clock_timestamp()`,
            })
            .where(eq(botChatRow.id, row.id))
            .returning()
          if (updated) finalRow = updated
        }

        const enqueuedRunIds: string[] = []
        for (const botId of targetBotIds) {
          const skillVersions = await snapshotBotSkills(tx, chat.team_id, botId)
          const run = await enqueueBotRun(tx, {
            teamId: chat.team_id,
            chatId: chat.id,
            botId,
            triggerUserId: actor.id,
            triggerRowId: finalRow.id,
            runMode: 'chat',
            configSnapshot: {
              skillVersions,
              ...(input.mentionSkillIds?.length ? { mentionSkillIds: input.mentionSkillIds } : {}),
            },
          })
          enqueuedRunIds.push(run.id)
        }

        const [rowView] = await hydrateChatRowViews(tx, chat.team_id, [finalRow])
        if (!rowView) throw new Error('未能读取新写入的消息行')
        return { row: rowView, enqueuedRunIds }
      })
    },

    /** 停止单次 Bot 运行（含运行中的隐藏子代理）。 */
    async stopRun(actor: SessionUser, runId: string) {
      const [run] = await db
        .select({ id: botRun.id, teamId: botRun.team_id, chatId: botRun.chat_id })
        .from(botRun)
        .where(eq(botRun.id, runId))
      if (!run) throw new ApiError(ERROR_CODES.NOT_FOUND, '运行记录不存在或不可见')
      await requireBotChat(db, actor, run.chatId, true)
      const stopped = await db.transaction((tx) => stopSingleBotRun(tx, run.teamId, run.id))
      if (!stopped) throw new ApiError(ERROR_CODES.NOT_FOUND, '运行记录不存在')
      return { runId: stopped.id, status: stopped.status }
    },
  }
}

export type BotChatsService = ReturnType<typeof createBotChatsService>
