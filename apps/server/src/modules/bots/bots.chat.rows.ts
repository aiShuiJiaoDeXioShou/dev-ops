import { and, eq, inArray, sql } from 'drizzle-orm'
import { Type, type Static } from 'typebox'
import type { Database } from '../../platform/database/client.ts'
import { authUser } from '../identity/identity.tables.ts'
import { botChat, botChatRow } from './bots.chat.tables.ts'
import type { BotRunTransaction } from './bots.run-queue.repository.ts'
import { notifyBotStream } from './bots.stream.ts'
import { bot } from './bots.tables.ts'

const uuid = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })

export const chatRowKindSchema = Type.Union([
  Type.Literal('user_message'),
  Type.Literal('assistant_message'),
  Type.Literal('tool_call'),
  Type.Literal('approval_card'),
  Type.Literal('subagent_status'),
  Type.Literal('routine_banner'),
  Type.Literal('divider'),
  Type.Literal('system_notice'),
])

export const chatRowSpeakerKindSchema = Type.Union([Type.Literal('user'), Type.Literal('bot'), Type.Literal('system')])

export const chatRowAttachmentSchema = Type.Object({
  id: uuid,
  fileName: Type.String(),
  sizeBytes: Type.Integer({ minimum: 0 }),
  contentType: Type.Union([Type.String(), Type.Null()]),
})

export const chatRowMentionSchema = Type.Object({
  kind: Type.Union([Type.Literal('bot'), Type.Literal('user'), Type.Literal('skill')]),
  id: uuid,
  name: Type.String(),
})

export const userMessageBodySchema = Type.Object({
  text: Type.String(),
  attachments: Type.Optional(Type.Array(chatRowAttachmentSchema)),
  mentions: Type.Optional(Type.Array(chatRowMentionSchema)),
  promptTemplateId: Type.Optional(uuid),
  promptTemplateName: Type.Optional(Type.String()),
})

export const assistantMessageBodySchema = Type.Object({
  text: Type.String(),
  thinking: Type.Optional(Type.String()),
  status: Type.Union([
    Type.Literal('streaming'),
    Type.Literal('done'),
    Type.Literal('stopped'),
    Type.Literal('failed'),
  ]),
  errorMessage: Type.Optional(Type.String()),
})

export const toolCallBodySchema = Type.Object({
  toolCallId: Type.String(),
  toolName: Type.String(),
  domain: Type.String(),
  summary: Type.String(),
  args: Type.Unknown(),
  status: Type.Union([
    Type.Literal('running'),
    Type.Literal('succeeded'),
    Type.Literal('failed'),
    Type.Literal('rejected'),
  ]),
  outputPreview: Type.Optional(Type.String()),
  isError: Type.Optional(Type.Boolean()),
  durationMs: Type.Optional(Type.Integer({ minimum: 0 })),
})

export const approvalCardBodySchema = Type.Object({
  approvalId: uuid,
  toolName: Type.String(),
  toolDomain: Type.String(),
  summary: Type.String(),
  args: Type.Unknown(),
  status: Type.Union([
    Type.Literal('pending'),
    Type.Literal('approved'),
    Type.Literal('always_allowed'),
    Type.Literal('rejected'),
    Type.Literal('expired'),
    Type.Literal('cancelled'),
  ]),
  decidedByName: Type.Optional(Type.String()),
  decisionNote: Type.Optional(Type.String()),
  expiresAt: Type.String(),
})

export const subagentStatusBodySchema = Type.Object({
  subagentRunId: uuid,
  label: Type.String(),
  goal: Type.String(),
  status: Type.Union([
    Type.Literal('queued'),
    Type.Literal('running'),
    Type.Literal('waiting_approval'),
    Type.Literal('succeeded'),
    Type.Literal('failed'),
    Type.Literal('stopped'),
  ]),
  summary: Type.Optional(Type.String()),
  failureMessage: Type.Optional(Type.String()),
})

export const routineBannerBodySchema = Type.Object({
  routineId: uuid,
  routineName: Type.String(),
  triggerKind: Type.Union([Type.Literal('cron'), Type.Literal('event')]),
  executionMode: Type.Union([Type.Literal('in_chat'), Type.Literal('alongside')]),
  summary: Type.Optional(Type.String()),
})

export const dividerBodySchema = Type.Object({
  reason: Type.Literal('new_context'),
  label: Type.String(),
  triggeredByName: Type.Optional(Type.String()),
})

export const systemNoticeBodySchema = Type.Object({
  level: Type.Union([Type.Literal('info'), Type.Literal('warning'), Type.Literal('error')]),
  text: Type.String(),
})

export const chatRowViewSchema = Type.Object({
  id: uuid,
  chatId: uuid,
  seq: Type.Integer({ minimum: 1 }),
  updatedSeq: Type.Integer({ minimum: 0 }),
  generation: Type.Integer({ minimum: 1 }),
  kind: chatRowKindSchema,
  speakerKind: chatRowSpeakerKindSchema,
  speakerId: Type.Union([uuid, Type.Null()]),
  speakerName: Type.Union([Type.String(), Type.Null()]),
  speakerAvatar: Type.Union([Type.String(), Type.Null()]),
  runId: Type.Union([uuid, Type.Null()]),
  body: Type.Record(Type.String(), Type.Unknown()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
})

export type BotChatRowKind = Static<typeof chatRowKindSchema>
export type BotChatRowSpeakerKind = Static<typeof chatRowSpeakerKindSchema>
export type BotChatRowView = Static<typeof chatRowViewSchema>
export type BotChatRowRecord = typeof botChatRow.$inferSelect

export interface AppendChatRowInput {
  teamId: string
  chatId: string
  generation: number
  kind: BotChatRowKind
  speakerKind: BotChatRowSpeakerKind
  speakerId?: string | null
  runId?: string | null
  clientRequestId?: string | null
  body: Record<string, unknown>
}

/**
 * 追加一条会话记录行，同步刷新会话最近活跃时间并广播 SSE 通知。
 * @param tx 当前写事务。
 * @param input 行归属、世代号、类型与结构化正文。
 * @returns 落库后的记录行。
 */
export async function appendChatRow(tx: BotRunTransaction, input: AppendChatRowInput): Promise<BotChatRowRecord> {
  const [inserted] = await tx
    .insert(botChatRow)
    .values({
      team_id: input.teamId,
      chat_id: input.chatId,
      generation: input.generation,
      kind: input.kind,
      speaker_kind: input.speakerKind,
      speaker_id: input.speakerId ?? null,
      run_id: input.runId ?? null,
      client_request_id: input.clientRequestId ?? null,
      body: input.body,
    })
    .returning()
  if (!inserted) throw new Error('未能写入会话记录行')

  await tx
    .update(botChat)
    .set({ last_row_at: inserted.created_at, updated_at: sql`clock_timestamp()` })
    .where(and(eq(botChat.id, input.chatId), eq(botChat.team_id, input.teamId)))

  await notifyBotStream(tx, {
    type: 'row',
    teamId: input.teamId,
    chatId: input.chatId,
    rowId: inserted.id,
    updatedSeq: inserted.updated_seq,
  })
  return inserted
}

/**
 * 更新既有记录行的正文（用于流式输出增量、工具结束、审批卡片状态变化或子代理进度更新），并递增 updated_seq。
 * @param db 数据库或事务连接。
 * @param teamId 所属团队。
 * @param chatId 所属会话。
 * @param rowId 目标记录行标识。
 * @param body 更新后的完整正文对象。
 * @returns 更新后的行记录；不存在时返回 null。
 */
export async function updateChatRowBody(
  db: Pick<Database, 'update' | 'execute'>,
  teamId: string,
  chatId: string,
  rowId: string,
  body: Record<string, unknown>,
): Promise<BotChatRowRecord | null> {
  const [updated] = await db
    .update(botChatRow)
    .set({
      body,
      updated_seq: sql`nextval('app.bot_chat_row_updated_seq')`,
      updated_at: sql`clock_timestamp()`,
    })
    .where(and(eq(botChatRow.id, rowId), eq(botChatRow.chat_id, chatId), eq(botChatRow.team_id, teamId)))
    .returning()
  if (!updated) return null
  await notifyBotStream(db, {
    type: 'row',
    teamId,
    chatId,
    rowId: updated.id,
    updatedSeq: updated.updated_seq,
  })
  return updated
}

/**
 * 批量补充发言人名称与头像，将会话记录行转换为接口和 SSE 共用的视图对象。
 * @param db 数据库或事务连接。
 * @param teamId 所属团队。
 * @param rows 原始记录行数组。
 * @returns 附带发言人展示信息的记录行视图数组。
 */
export async function hydrateChatRowViews(
  db: Pick<Database, 'select'>,
  teamId: string,
  rows: readonly BotChatRowRecord[],
): Promise<BotChatRowView[]> {
  if (rows.length === 0) return []
  const userIds = [
    ...new Set(rows.filter((r) => r.speaker_kind === 'user' && r.speaker_id).map((r) => r.speaker_id as string)),
  ]
  const botIds = [
    ...new Set(rows.filter((r) => r.speaker_kind === 'bot' && r.speaker_id).map((r) => r.speaker_id as string)),
  ]

  const [users, bots] = await Promise.all([
    userIds.length
      ? db
          .select({ id: authUser.id, name: authUser.name, avatar: authUser.image })
          .from(authUser)
          .where(inArray(authUser.id, userIds))
      : [],
    botIds.length
      ? db
          .select({ id: bot.id, name: bot.name, avatar: bot.avatar_key })
          .from(bot)
          .where(and(eq(bot.team_id, teamId), inArray(bot.id, botIds)))
      : [],
  ])

  const userMap = new Map(users.map((u) => [u.id, u]))
  const botMap = new Map(bots.map((b) => [b.id, b]))

  return rows.map((row) => {
    const kind = row.kind
    const speakerKind = row.speaker_kind
    if (
      kind !== 'user_message' &&
      kind !== 'assistant_message' &&
      kind !== 'tool_call' &&
      kind !== 'approval_card' &&
      kind !== 'subagent_status' &&
      kind !== 'routine_banner' &&
      kind !== 'divider' &&
      kind !== 'system_notice'
    ) {
      throw new Error('数据库中的会话记录行类型不合法')
    }
    if (speakerKind !== 'user' && speakerKind !== 'bot' && speakerKind !== 'system') {
      throw new Error('数据库中的会话发言方类型不合法')
    }

    let speakerName: string | null = null
    let speakerAvatar: string | null = null
    if (speakerKind === 'user' && row.speaker_id) {
      const user = userMap.get(row.speaker_id)
      speakerName = user?.name ?? '已移除成员'
      speakerAvatar = user?.avatar ?? null
    } else if (speakerKind === 'bot' && row.speaker_id) {
      const botRecord = botMap.get(row.speaker_id)
      speakerName = botRecord?.name ?? '已移除智能体'
      speakerAvatar = botRecord?.avatar ?? null
    }

    const body =
      row.body && typeof row.body === 'object' && !Array.isArray(row.body) ? (row.body as Record<string, unknown>) : {}

    return {
      id: row.id,
      chatId: row.chat_id,
      seq: row.seq,
      updatedSeq: row.updated_seq,
      generation: row.generation,
      kind,
      speakerKind,
      speakerId: row.speaker_id,
      speakerName,
      speakerAvatar,
      runId: row.run_id,
      body,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }
  })
}

/**
 * 提取会话记录行的简短预览文本，用于左侧会话列表。
 * @param row 最近一条记录行。
 * @returns 不超过 120 字的纯文本预览。
 */
export function chatRowPreview(row: Pick<BotChatRowRecord, 'kind' | 'body'> | undefined): string {
  if (!row) return ''
  const body = row.body && typeof row.body === 'object' ? (row.body as Record<string, unknown>) : {}
  const pickString = (key: string) => (typeof body[key] === 'string' ? body[key].trim() : '')
  switch (row.kind) {
    case 'user_message':
    case 'assistant_message': {
      const text = pickString('text')
      if (text) return text.replace(/\s+/gu, ' ').slice(0, 120)
      return row.kind === 'user_message' ? '[附件消息]' : '[生成中…]'
    }
    case 'approval_card':
      return `[待审批] ${pickString('summary')}`.slice(0, 120)
    case 'tool_call':
      return `[工具] ${pickString('summary') || pickString('toolName')}`.slice(0, 120)
    case 'subagent_status':
      return `[后台任务] ${pickString('label')}`.slice(0, 120)
    case 'routine_banner':
      return `[自动化] ${pickString('routineName')}`.slice(0, 120)
    case 'divider':
      return '── 已开启新上下文 ──'
    case 'system_notice':
      return pickString('text').slice(0, 120)
    default:
      return ''
  }
}
