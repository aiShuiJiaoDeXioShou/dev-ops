import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { ApiError } from '../../platform/http/errors.ts'
import { requireTeamMember, type SessionUser } from '../identity/identity.session.ts'
import { authUser } from '../identity/identity.tables.ts'
import type { BotApprovalListFilters, BotApprovalView, DecideBotApprovalInput } from './bots.approvals.schema.ts'
import { requireBotChat } from './bots.chat.access.ts'
import { botApproval, botChatMember, botChatRow, botToolPolicy } from './bots.chat.tables.ts'
import { notifyBotStream } from './bots.stream.ts'
import { bot, botRun } from './bots.tables.ts'
import { redactChatContent } from './runtime/content.ts'

function missingApproval(): never {
  throw new ApiError(ERROR_CODES.BOT_APPROVAL_NOT_FOUND, '审批记录不存在或不可见')
}

function toStatus(value: string): BotApprovalView['status'] {
  if (
    value === 'pending' ||
    value === 'approved' ||
    value === 'always_allowed' ||
    value === 'rejected' ||
    value === 'expired' ||
    value === 'cancelled'
  ) {
    return value
  }
  throw new Error('数据库中的审批状态不合法')
}

/**
 * 创建非阻塞审批与工具策略服务。
 * @param db 平台数据库连接。
 * @returns 审批查询、审批决策（支持单次允许/始终允许/拒绝并唤醒挂起运行）以及 Bot 工具策略管理用例。
 */
export function createBotApprovalsService(db: Database) {
  async function loadView(reader: Pick<Database, 'select'>, approvalId: string): Promise<BotApprovalView> {
    const [row] = await reader
      .select({
        record: botApproval,
        botName: sql<string>`coalesce(${bot.name}, '已移除智能体')`,
        decidedByName: authUser.name,
      })
      .from(botApproval)
      .leftJoin(bot, and(eq(bot.id, botApproval.bot_id), eq(bot.team_id, botApproval.team_id)))
      .leftJoin(authUser, eq(authUser.id, botApproval.decided_by))
      .where(eq(botApproval.id, approvalId))
    if (!row) missingApproval()
    return {
      id: row.record.id,
      teamId: row.record.team_id,
      chatId: row.record.chat_id,
      runId: row.record.run_id,
      rowId: row.record.row_id,
      botId: row.record.bot_id,
      botName: row.botName,
      triggerUserId: row.record.trigger_user_id,
      toolName: row.record.tool_name,
      toolDomain: row.record.tool_domain,
      summary: row.record.summary,
      args: row.record.args,
      status: toStatus(row.record.status),
      decidedBy: row.record.decided_by,
      decidedByName: row.decidedByName,
      decidedAt: row.record.decided_at?.toISOString() ?? null,
      decisionNote: row.record.decision_note,
      expiresAt: row.record.expires_at.toISOString(),
      createdAt: row.record.created_at.toISOString(),
    }
  }

  return {
    /** 列出当前成员可见会话中的审批记录。 */
    async list(actor: SessionUser, teamId: string, filters: BotApprovalListFilters) {
      await requireTeamMember(db, actor.id, teamId)
      const rows = await db
        .select({
          record: botApproval,
          botName: sql<string>`coalesce(${bot.name}, '已移除智能体')`,
          decidedByName: authUser.name,
        })
        .from(botApproval)
        .innerJoin(
          botChatMember,
          and(
            eq(botChatMember.team_id, teamId),
            eq(botChatMember.chat_id, botApproval.chat_id),
            eq(botChatMember.member_kind, 'user'),
            eq(botChatMember.member_id, actor.id),
            isNull(botChatMember.removed_at),
          ),
        )
        .leftJoin(bot, and(eq(bot.id, botApproval.bot_id), eq(bot.team_id, teamId)))
        .leftJoin(authUser, eq(authUser.id, botApproval.decided_by))
        .where(
          and(
            eq(botApproval.team_id, teamId),
            filters.status ? eq(botApproval.status, filters.status) : undefined,
            filters.chatId ? eq(botApproval.chat_id, filters.chatId) : undefined,
            filters.botId ? eq(botApproval.bot_id, filters.botId) : undefined,
          ),
        )
        .orderBy(desc(botApproval.created_at))
        .limit(100)

      return {
        items: rows.map((row) => ({
          id: row.record.id,
          teamId: row.record.team_id,
          chatId: row.record.chat_id,
          runId: row.record.run_id,
          rowId: row.record.row_id,
          botId: row.record.bot_id,
          botName: row.botName,
          triggerUserId: row.record.trigger_user_id,
          toolName: row.record.tool_name,
          toolDomain: row.record.tool_domain,
          summary: row.record.summary,
          args: row.record.args,
          status: toStatus(row.record.status),
          decidedBy: row.record.decided_by,
          decidedByName: row.decidedByName,
          decidedAt: row.record.decided_at?.toISOString() ?? null,
          decisionNote: row.record.decision_note,
          expiresAt: row.record.expires_at.toISOString(),
          createdAt: row.record.created_at.toISOString(),
        })),
      }
    },

    /** 对待审批工具做出决策，更新审批卡片并立即将挂起运行重新入队续跑。 */
    async decide(actor: SessionUser, approvalId: string, input: DecideBotApprovalInput): Promise<BotApprovalView> {
      const note = input.note ? redactChatContent(input.note.trim()) : null
      return db.transaction(async (tx) => {
        const [approval] = await tx.select().from(botApproval).where(eq(botApproval.id, approvalId)).for('update')
        if (!approval) missingApproval()

        await requireBotChat(tx, actor, approval.chat_id, true)

        if (approval.status !== 'pending') {
          throw new ApiError(ERROR_CODES.BOT_APPROVAL_STATE_CONFLICT, '该审批已被处理或已失效')
        }
        if (approval.expires_at.getTime() <= Date.now()) {
          await tx
            .update(botApproval)
            .set({ status: 'expired', decided_at: sql`clock_timestamp()`, updated_at: sql`clock_timestamp()` })
            .where(eq(botApproval.id, approval.id))
          throw new ApiError(ERROR_CODES.BOT_APPROVAL_STATE_CONFLICT, '该审批已超时失效')
        }

        const nextStatus =
          input.decision === 'approve' ? 'approved' : input.decision === 'always_allow' ? 'always_allowed' : 'rejected'

        await tx
          .update(botApproval)
          .set({
            status: nextStatus,
            decided_by: actor.id,
            decided_at: sql`clock_timestamp()`,
            decision_note: note,
            updated_at: sql`clock_timestamp()`,
          })
          .where(and(eq(botApproval.id, approval.id), eq(botApproval.status, 'pending')))

        if (input.decision === 'always_allow') {
          await tx
            .insert(botToolPolicy)
            .values({
              team_id: approval.team_id,
              bot_id: approval.bot_id,
              tool_name: approval.tool_name,
              effect: 'allow',
              created_by: actor.id,
            })
            .onConflictDoUpdate({
              target: [botToolPolicy.team_id, botToolPolicy.bot_id, botToolPolicy.tool_name],
              set: { effect: 'allow', created_by: actor.id, updated_at: sql`clock_timestamp()` },
            })
        }

        const cardPatch = {
          status: nextStatus,
          decidedByName: actor.name,
          ...(note ? { decisionNote: note } : {}),
        }
        const [updatedRow] = await tx
          .update(botChatRow)
          .set({
            updated_seq: sql`nextval('app.bot_chat_row_updated_seq')`,
            body: sql`${botChatRow.body} || ${JSON.stringify(cardPatch)}::jsonb`,
            updated_at: sql`clock_timestamp()`,
          })
          .where(and(eq(botChatRow.id, approval.row_id), eq(botChatRow.team_id, approval.team_id)))
          .returning({ updatedSeq: botChatRow.updated_seq })

        // 唤醒挂起的运行：把审批结果写入 pending_state 并恢复 queued，执行进程将立刻续跑
        const resolution = {
          approvalId: approval.id,
          decision: nextStatus,
          decidedByUserId: actor.id,
          decidedByName: actor.name,
          ...(note ? { note } : {}),
        }
        const [resumed] = await tx
          .update(botRun)
          .set({
            status: 'queued',
            pending_state: sql`coalesce(${botRun.pending_state}, '{}'::jsonb) || ${JSON.stringify({
              approvalResolution: resolution,
            })}::jsonb`,
            updated_at: sql`clock_timestamp()`,
          })
          .where(and(eq(botRun.id, approval.run_id), eq(botRun.status, 'waiting_approval')))
          .returning({ id: botRun.id })

        await notifyBotStream(tx, {
          type: 'approval',
          teamId: approval.team_id,
          chatId: approval.chat_id,
          approvalId: approval.id,
          rowId: approval.row_id,
          ...(updatedRow ? { updatedSeq: updatedRow.updatedSeq } : {}),
          status: nextStatus,
        })
        if (resumed) {
          await notifyBotStream(tx, {
            type: 'run',
            teamId: approval.team_id,
            chatId: approval.chat_id,
            runId: resumed.id,
            status: 'queued',
          })
        }
        return loadView(tx, approval.id)
      })
    },

    /** 列出指定 Bot 已保存的「始终允许/禁止」工具策略。 */
    async listPolicies(actor: SessionUser, botId: string) {
      const [targetBot] = await db
        .select({ id: bot.id, teamId: bot.team_id })
        .from(bot)
        .where(and(eq(bot.id, botId), isNull(bot.deleted_at)))
      if (!targetBot) throw new ApiError(ERROR_CODES.BOT_NOT_FOUND, 'Bot 不存在或已删除')
      await requireTeamMember(db, actor.id, targetBot.teamId)
      const rows = await db
        .select()
        .from(botToolPolicy)
        .where(and(eq(botToolPolicy.team_id, targetBot.teamId), eq(botToolPolicy.bot_id, botId)))
        .orderBy(desc(botToolPolicy.updated_at))
      return {
        items: rows.map((row) => {
          const effect = row.effect
          if (effect !== 'allow' && effect !== 'deny') throw new Error('数据库中的工具策略不合法')
          return {
            id: row.id,
            botId: row.bot_id,
            toolName: row.tool_name,
            effect: effect as 'allow' | 'deny',
            createdBy: row.created_by,
            createdAt: row.created_at.toISOString(),
          }
        }),
      }
    },

    /** 移除某条 Bot 工具自动放行策略，恢复为按审批模式确认。 */
    async removePolicy(actor: SessionUser, botId: string, toolName: string) {
      const [targetBot] = await db
        .select({ id: bot.id, teamId: bot.team_id })
        .from(bot)
        .where(and(eq(bot.id, botId), isNull(bot.deleted_at)))
      if (!targetBot) throw new ApiError(ERROR_CODES.BOT_NOT_FOUND, 'Bot 不存在或已删除')
      await requireTeamMember(db, actor.id, targetBot.teamId, ['admin', 'developer'])
      await db
        .delete(botToolPolicy)
        .where(
          and(
            eq(botToolPolicy.team_id, targetBot.teamId),
            eq(botToolPolicy.bot_id, botId),
            eq(botToolPolicy.tool_name, toolName),
          ),
        )
      return { botId, toolName, removed: true as const }
    },
  }
}

export type BotApprovalsService = ReturnType<typeof createBotApprovalsService>
