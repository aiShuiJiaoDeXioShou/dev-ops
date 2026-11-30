import { and, eq } from 'drizzle-orm'
import { Check } from 'typebox/value'
import type { Database } from '../../platform/database/client.ts'
import { userMessageBodySchema } from '../bots/bots.chat.rows.ts'
import { botChatRow } from '../bots/bots.chat.tables.ts'
import { findAttachmentById } from './attachments.repository.ts'

/**
 * 读取指定会话记录行所引用的已绑定附件，调用方需先校验会话成员关系。
 * @param db 数据库或当前事务。
 * @param input 团队、会话、记录行和附件标识。
 * @returns 同团队的附件记录，无对应关系时返回 undefined。
 */
export async function findChatRowAttachment(
  db: Database | Parameters<Parameters<Database['transaction']>[0]>[0],
  input: { teamId: string; chatId: string; rowId: string; attachmentId: string },
) {
  const [row] = await db
    .select({ body: botChatRow.body, kind: botChatRow.kind })
    .from(botChatRow)
    .where(
      and(eq(botChatRow.id, input.rowId), eq(botChatRow.team_id, input.teamId), eq(botChatRow.chat_id, input.chatId)),
    )
  if (!row || row.kind !== 'user_message') return undefined
  if (!Check(userMessageBodySchema, row.body)) throw new Error('数据库中的会话消息格式不合法')
  if (!row.body.attachments?.some(({ id }) => id === input.attachmentId)) return undefined
  const attachmentRow = await findAttachmentById(db, input.attachmentId)
  if (
    attachmentRow?.status !== 'bound' ||
    attachmentRow.target_type !== 'bot_message' ||
    attachmentRow.team_id !== input.teamId ||
    attachmentRow.purged_at
  ) {
    return undefined
  }
  return attachmentRow
}
