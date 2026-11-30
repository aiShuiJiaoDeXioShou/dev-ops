import { and, asc, count, desc, eq, ilike, ne, or, sql, type SQL } from 'drizzle-orm'
import type { Database } from '../../../platform/database/client.ts'
import { isUniqueViolation } from '../../../platform/database/errors.ts'
import { ERROR_CODES } from '../../../platform/http/error-codes.ts'
import { ApiError } from '../../../platform/http/errors.ts'
import {
  lockBotRunLease,
  type BotRunLease,
  type BotRunRecord,
  type BotRunTransaction,
} from '../bots.run-queue.repository.ts'
import { botMemory } from '../bots.tables.ts'
import { hasChatCredential } from './content.ts'

export const MAX_MEMORY_LENGTH = 2000
export const ESSENTIAL_MEMORY_BUDGET_BYTES = 8192

export interface MemoryDraft {
  scope: 'bot' | 'user'
  content: string
  essential: boolean
}

export interface MemoryEntry extends MemoryDraft {
  id: string
}

export interface MemoryPatch {
  content?: string
  essential?: boolean
}

export interface MemoryStore {
  search(query: string, limit: number): Promise<MemoryEntry[]>
  add(entry: MemoryDraft): Promise<MemoryEntry>
  patch(id: string, change: MemoryPatch): Promise<MemoryEntry>
  remove(id: string): Promise<void>
}

const USER_LIMIT = 100
const BOT_LIMIT = 200
type ReadDb = Pick<Database, 'select'>
export type MemoryRow = typeof botMemory.$inferSelect
export type MemoryScope = { teamId: string; botId: string; userId: string }

/**
 * 规范化记忆文本用于去重和模糊检索（统一小写并折叠空白）。
 * @param text 原始记忆正文或查询词。
 * @returns 规范化字符串。
 */
export function normalizeMemory(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

function missing(): never {
  throw new ApiError(ERROR_CODES.NOT_FOUND, '记忆不存在或不可见')
}

function limitExceeded(): never {
  throw new ApiError(ERROR_CODES.BOT_MEMORY_LIMIT, '记忆已达到容量上限，请先清理已有条目')
}

function checkedContent(value: string) {
  const content = value.trim()
  if (!content || [...content].length > MAX_MEMORY_LENGTH) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, `记忆须为 1 至 ${MAX_MEMORY_LENGTH} 个字符`)
  }
  if (hasChatCredential(content)) throw new ApiError(ERROR_CODES.BOT_MEMORY_SECRET, '请移除记忆中的疑似凭据')
  return content
}

function knownScope(row: MemoryRow): MemoryDraft['scope'] {
  if (row.scope !== 'bot' && row.scope !== 'user') throw new Error('数据库中的记忆范围不合法')
  return row.scope
}

function toMemoryEntry(row: MemoryRow): MemoryEntry {
  return { id: row.id, scope: knownScope(row), content: row.content, essential: row.essential }
}

function visible(scope: MemoryScope) {
  return and(
    eq(botMemory.team_id, scope.teamId),
    eq(botMemory.bot_id, scope.botId),
    or(eq(botMemory.scope, 'bot'), and(eq(botMemory.scope, 'user'), eq(botMemory.user_id, scope.userId))),
  )
}

function target(scope: MemoryScope, kind: MemoryDraft['scope']) {
  return and(
    eq(botMemory.team_id, scope.teamId),
    eq(botMemory.bot_id, scope.botId),
    eq(botMemory.scope, kind),
    kind === 'user' ? eq(botMemory.user_id, scope.userId) : undefined,
  )
}

/**
 * 按团队与 Bot 串行维护记忆条数和常驻字节预算。
 * @param tx 当前写事务。
 * @param scope 团队与 Bot 归属。
 * @returns 获取事务级咨询锁后完成。
 */
export async function lockMemoryScope(tx: BotRunTransaction, scope: Pick<MemoryScope, 'teamId' | 'botId'>) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`bot-memory:${scope.teamId}:${scope.botId}`}, 0))`,
  )
}

async function assertBudget(tx: BotRunTransaction, scope: MemoryScope, entry: MemoryDraft, replacing?: string) {
  if (!entry.essential) return
  const bytes = sql`sum(octet_length(to_json(${botMemory.content})::text) + 3)`
  const groups = tx
    .select({ kind: botMemory.scope, size: sql<number>`${bytes}`.mapWith(Number).as('size') })
    .from(botMemory)
    .where(
      and(
        eq(botMemory.team_id, scope.teamId),
        eq(botMemory.bot_id, scope.botId),
        eq(botMemory.essential, true),
        replacing ? ne(botMemory.id, replacing) : undefined,
        entry.scope === 'user' ? or(eq(botMemory.scope, 'bot'), eq(botMemory.user_id, scope.userId)) : undefined,
      ),
    )
    .groupBy(botMemory.scope, botMemory.user_id)
    .as('memory_budget')
  const totals = await tx
    .select({ kind: groups.kind, maximum: sql<number>`max(${groups.size})`.mapWith(Number) })
    .from(groups)
    .groupBy(groups.kind)
  const used = totals.reduce((sum, row) => sum + row.maximum, 0)
  if (used + Buffer.byteLength(`- ${JSON.stringify(entry.content)}\n`) > ESSENTIAL_MEMORY_BUDGET_BYTES) limitExceeded()
}

/**
 * 复用规范化后相同的条目，或在容量允许时保存带有来源会话的新条目。
 * @param tx 写事务。
 * @param scope 记忆归属范围。
 * @param entry 新记忆内容与范围。
 * @param source 来源用户、来源会话与写入方类型。
 * @returns 持久化后的记忆记录。
 */
export async function addScopedMemory(
  tx: BotRunTransaction,
  scope: MemoryScope,
  entry: MemoryDraft,
  source: { userId: string; chatId?: string; kind: 'user' | 'bot' },
) {
  const content = checkedContent(entry.content)
  const normalized = normalizeMemory(content)
  const within = target(scope, entry.scope)
  const [previous] = await tx
    .select()
    .from(botMemory)
    .where(and(within, eq(botMemory.normalized_content, normalized)))
  if (previous) return previous
  const [total] = await tx.select({ amount: count() }).from(botMemory).where(within)
  if ((total?.amount ?? 0) >= (entry.scope === 'bot' ? BOT_LIMIT : USER_LIMIT)) limitExceeded()
  await assertBudget(tx, scope, { ...entry, content })
  const [saved] = await tx
    .insert(botMemory)
    .values({
      team_id: scope.teamId,
      bot_id: scope.botId,
      scope: entry.scope,
      user_id: entry.scope === 'user' ? scope.userId : null,
      content,
      normalized_content: normalized,
      essential: entry.essential,
      source_user_id: source.userId,
      source_chat_id: source.chatId ?? null,
      updated_by_kind: source.kind,
    })
    .returning()
  if (!saved) throw new Error('未能保存 Bot 记忆')
  return saved
}

/**
 * 更新可写记忆中明确提供的字段，保留原始来源和归属。
 * @param tx 写事务。
 * @param row 原记录。
 * @param change 待更新字段。
 * @param kind 写入方（bot 或 user）。
 * @returns 更新后的记忆记录。
 */
export async function patchScopedMemory(
  tx: BotRunTransaction,
  row: MemoryRow,
  change: MemoryPatch,
  kind: 'bot' | 'user',
) {
  if (change.content === undefined && change.essential === undefined) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '请提供需要修改的记忆字段')
  }
  const content = change.content === undefined ? row.content : checkedContent(change.content)
  const essential = change.essential ?? row.essential
  const scope = { teamId: row.team_id, botId: row.bot_id, userId: row.user_id ?? row.source_user_id }
  await assertBudget(tx, scope, { scope: knownScope(row), content, essential }, row.id)
  try {
    const [updated] = await tx
      .update(botMemory)
      .set({
        content,
        essential,
        normalized_content: normalizeMemory(content),
        updated_by_kind: kind,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botMemory.id, row.id), eq(botMemory.team_id, row.team_id)))
      .returning()
    if (!updated) missing()
    return updated
  } catch (error) {
    if (isUniqueViolation(error)) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '该范围已存在相同内容的记忆')
    throw error
  }
}

/**
 * 读取当前执行范围内的常驻记忆，供模型系统提示词按字节预算注入。
 * @param db 数据库连接。
 * @param scope 团队、Bot 与触发人范围。
 * @returns 常驻记忆数组。
 */
export async function readEssentialMemories(db: ReadDb, scope: MemoryScope): Promise<MemoryEntry[]> {
  const rows = await db
    .select()
    .from(botMemory)
    .where(and(visible(scope), eq(botMemory.essential, true)))
    .orderBy(desc(botMemory.updated_at), desc(botMemory.id))
    .limit(USER_LIMIT + BOT_LIMIT)
  return rows.map(toMemoryEntry)
}

/**
 * 生成中文关键词匹配条件，结合子串与 PostgreSQL trigram。
 * @param query 查询关键词。
 * @returns WHERE 过滤条件与相关性排序表达式。
 */
export function memorySearchCondition(query?: string): { filter?: SQL; relevance?: SQL } {
  const search = normalizeMemory(query ?? '').slice(0, 200)
  if (!search) return {}
  const escaped = search.replace(/[\\%_]/gu, '\\$&')
  return {
    filter: or(
      ilike(botMemory.normalized_content, `%${escaped}%`),
      search.length >= 3 ? sql`${search} <% ${botMemory.normalized_content}` : undefined,
    ),
    relevance: sql`case when ${botMemory.normalized_content} ilike ${`%${escaped}%`} then 1 else 0 end desc, word_similarity(${search}, ${botMemory.normalized_content}) desc`,
  }
}

/**
 * 装配单次运行内的 PostgreSQL 记忆端口；每次读写均校验运行租约仍有效。
 * @param db 执行服务数据库。
 * @param run 当前运行记录。
 * @param lease 当前运行租约。
 * @returns 记忆检索、新增、局部修改与删除能力。
 */
export function createPgMemoryStore(db: Database, run: BotRunRecord, lease: BotRunLease): MemoryStore {
  const scope = { teamId: run.team_id, botId: run.bot_id, userId: run.trigger_user_id }

  async function withLease<Result>(action: (tx: BotRunTransaction) => Promise<Result>, write: boolean) {
    return db.transaction(async (tx) => {
      const claimed = await lockBotRunLease(tx, lease)
      if (
        !claimed ||
        claimed.stop_requested ||
        claimed.team_id !== scope.teamId ||
        claimed.bot_id !== scope.botId ||
        claimed.trigger_user_id !== scope.userId ||
        claimed.chat_id !== run.chat_id
      ) {
        missing()
      }
      if (write) await lockMemoryScope(tx, scope)
      return action(tx)
    })
  }

  async function find(tx: BotRunTransaction, id: string) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(id)) missing()
    const [row] = await tx
      .select()
      .from(botMemory)
      .where(and(visible(scope), eq(botMemory.id, id)))
    if (!row) missing()
    return row
  }

  return {
    search(query, limit) {
      return withLease(async (tx) => {
        const match = memorySearchCondition(query)
        const rows = await tx
          .select()
          .from(botMemory)
          .where(and(visible(scope), match.filter))
          .orderBy(...(match.relevance ? [match.relevance] : []), desc(botMemory.updated_at), asc(botMemory.id))
          .limit(Math.min(50, Math.max(0, Math.floor(limit))))
        return rows.map(toMemoryEntry)
      }, false)
    },
    add(entry) {
      return withLease(
        async (tx) =>
          toMemoryEntry(
            await addScopedMemory(tx, scope, entry, {
              userId: scope.userId,
              chatId: run.chat_id,
              kind: 'bot',
            }),
          ),
        true,
      )
    },
    patch(id, change) {
      return withLease(
        async (tx) => toMemoryEntry(await patchScopedMemory(tx, await find(tx, id), change, 'bot')),
        true,
      )
    },
    remove(id) {
      return withLease(async (tx) => {
        const row = await find(tx, id)
        await tx.delete(botMemory).where(and(eq(botMemory.id, row.id), visible(scope)))
      }, true)
    },
  }
}
