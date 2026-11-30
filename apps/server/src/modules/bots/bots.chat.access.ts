import { and, eq, isNull } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { ApiError } from '../../platform/http/errors.ts'
import { requireTeamMember, type SessionUser } from '../identity/identity.session.ts'
import { botChat, botChatMember } from './bots.chat.tables.ts'
import type { BotRunTransaction } from './bots.run-queue.repository.ts'

export type BotChatRecord = typeof botChat.$inferSelect

function missingChat(): never {
  throw new ApiError(ERROR_CODES.BOT_CHAT_NOT_FOUND, '会话不存在或不可见')
}

/**
 * 校验当前成员对会话的访问权限，默认只读；写入操作要求非浏览者且会话未归档。
 * @param db 数据库连接或事务。
 * @param actor 当前登录用户。
 * @param chatId 会话标识。
 * @param writable 是否需要写权限（发消息、上传附件、管理成员等）。
 * @returns 已校验归属的会话记录与成员角色。
 * @throws 非成员、跨团队或已软删除时返回 BOT_CHAT_NOT_FOUND；只读或已归档时返回业务错误。
 */
export async function requireBotChat(
  db: Pick<Database, 'select'>,
  actor: SessionUser,
  chatId: string,
  writable = false,
): Promise<BotChatRecord & { actorRole: string }> {
  const [chat] = await db
    .select()
    .from(botChat)
    .where(and(eq(botChat.id, chatId), isNull(botChat.deleted_at)))
  if (!chat) missingChat()

  const membership = await requireTeamMember(db, actor.id, chat.team_id).catch(() => missingChat())
  const [chatMember] = await db
    .select({ id: botChatMember.id })
    .from(botChatMember)
    .where(
      and(
        eq(botChatMember.team_id, chat.team_id),
        eq(botChatMember.chat_id, chat.id),
        eq(botChatMember.member_kind, 'user'),
        eq(botChatMember.member_id, actor.id),
        isNull(botChatMember.removed_at),
      ),
    )
  if (!chatMember) missingChat()

  if (writable) {
    if (membership.role === 'viewer') throw new ApiError(ERROR_CODES.FORBIDDEN, '浏览者无权在会话中执行写操作')
    if (chat.archived_at !== null) throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '已归档会话不支持写入操作')
  }
  return { ...chat, actorRole: membership.role }
}

/**
 * 在写事务中锁定会话并校验当前成员可写入，供发送消息、开启新上下文及附件绑定共用。
 * @param tx 当前写事务。
 * @param actor 当前登录用户。
 * @param chatId 会话标识。
 * @returns 已加行锁的会话记录。
 */
export async function lockWritableBotChat(
  tx: BotRunTransaction,
  actor: SessionUser,
  chatId: string,
): Promise<BotChatRecord & { actorRole: string }> {
  const [locked] = await tx
    .select()
    .from(botChat)
    .where(and(eq(botChat.id, chatId), isNull(botChat.deleted_at)))
    .for('update')
  if (!locked) missingChat()
  return requireBotChat(tx, actor, chatId, true)
}

/**
 * 查询当前成员在指定团队下可访问的全部活跃会话 ID 集合，供 SSE 过滤推送范围。
 * @param db 数据库连接。
 * @param teamId 团队标识。
 * @param userId 用户标识。
 * @returns 可见的会话 ID 集合。
 */
export async function listAccessibleChatIds(db: Pick<Database, 'select'>, teamId: string, userId: string) {
  const rows = await db
    .select({ chatId: botChat.id })
    .from(botChatMember)
    .innerJoin(
      botChat,
      and(eq(botChat.id, botChatMember.chat_id), eq(botChat.team_id, teamId), isNull(botChat.deleted_at)),
    )
    .where(
      and(
        eq(botChatMember.team_id, teamId),
        eq(botChatMember.member_kind, 'user'),
        eq(botChatMember.member_id, userId),
        isNull(botChatMember.removed_at),
      ),
    )
  return new Set(rows.map((row) => row.chatId))
}
