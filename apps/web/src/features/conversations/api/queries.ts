import { queryOptions, type QueryClient } from '@tanstack/react-query'
import type { ApiQuery, ApiSuccessData } from '@dev-ops/api-client'
import { apiClient } from '@/shared/api/client'

export type BotChatListData = ApiSuccessData<'/api/v1/teams/{teamId}/bot-chats', 'get'>
export type BotChatListItem = BotChatListData['items'][number]
export type BotChatDetail = ApiSuccessData<'/api/v1/bot-chats/{chatId}', 'get'>
export type BotChatRowsData = ApiSuccessData<'/api/v1/bot-chats/{chatId}/rows', 'get'>
export type BotChatRow = BotChatRowsData['items'][number]
export type BotApproval = ApiSuccessData<'/api/v1/teams/{teamId}/bot-approvals', 'get'>['items'][number]
export type BotRoutine = ApiSuccessData<'/api/v1/teams/{teamId}/bot-routines', 'get'>['items'][number]

export const chatsQueryKey = ['bot-chats']
export const chatDetailQueryKey = ['bot-chat-detail']
export const chatRowsQueryKey = ['bot-chat-rows']
export const approvalsQueryKey = ['bot-approvals']
export const routinesQueryKey = ['bot-routines']

/** 兼容旧引用名的会话列表查询键。 */
export const conversationsQueryKey = chatsQueryKey

/** 查询当前团队中用户可见的私聊与群聊列表及待审批总数。 */
export function botChatsOptions(teamId: string, query?: string, includeArchived = false) {
  return queryOptions({
    queryKey: [...chatsQueryKey, teamId, query ?? '', includeArchived],
    queryFn: ({ signal }) =>
      apiClient.listBotChats(
        teamId,
        {
          ...(query ? { query } : {}),
          ...(includeArchived ? { includeArchived: true } : {}),
        },
        { signal },
      ),
  })
}

/** 读取单个会话的详情、成员、活跃运行与可用技能候选。 */
export function botChatDetailOptions(chatId: string) {
  return queryOptions({
    queryKey: [...chatDetailQueryKey, chatId],
    queryFn: ({ signal }) => apiClient.getBotChat(chatId, { signal }),
    enabled: Boolean(chatId),
  })
}

/** 读取会话最新的记录行列表，供单源时间线渲染。 */
export function botChatRowsOptions(chatId: string) {
  return queryOptions({
    queryKey: [...chatRowsQueryKey, chatId],
    queryFn: ({ signal }) => apiClient.listBotChatRows(chatId, { limit: 80 }, { signal }),
    enabled: Boolean(chatId),
  })
}

/** 查询团队或指定会话的写工具审批记录。 */
export function botApprovalsOptions(teamId: string, filters?: ApiQuery<'/api/v1/teams/{teamId}/bot-approvals', 'get'>) {
  return queryOptions({
    queryKey: [...approvalsQueryKey, teamId, filters ?? {}],
    queryFn: ({ signal }) => apiClient.listBotApprovals(teamId, filters, { signal }),
    enabled: Boolean(teamId),
  })
}

/** 查询团队或指定会话的自动化任务（Routine）列表。 */
export function botRoutinesOptions(teamId: string, filters?: ApiQuery<'/api/v1/teams/{teamId}/bot-routines', 'get'>) {
  return queryOptions({
    queryKey: [...routinesQueryKey, teamId, filters ?? {}],
    queryFn: ({ signal }) => apiClient.listBotRoutines(teamId, filters, { signal }),
    enabled: Boolean(teamId),
  })
}

/**
 * 合并已有与新增/更新的会话记录行，按 seq 升序去重，保留最新 updatedSeq。
 * @param existing 当前缓存中的记录行。
 * @param incoming 增量拉取或前置分页获取的记录行。
 * @returns 去重并按 seq 升序排列的新数组。
 */
export function mergeChatRows(existing: readonly BotChatRow[], incoming: readonly BotChatRow[]): BotChatRow[] {
  if (incoming.length === 0) return existing.slice()
  const byId = new Map<string, BotChatRow>()
  for (const row of existing) byId.set(row.id, row)
  for (const row of incoming) {
    const previous = byId.get(row.id)
    if (!previous || row.updatedSeq >= previous.updatedSeq) {
      byId.set(row.id, row)
    }
  }
  return [...byId.values()].sort((left, right) => left.seq - right.seq)
}

/**
 * 按当前缓存中的 latestUpdatedSeq 增量拉取会话记录行并就地合并，减少全量重绘与网络开销。
 * @param client React Query 客户端。
 * @param chatId 目标会话标识。
 */
export async function syncBotChatRowsDelta(client: QueryClient, chatId: string): Promise<void> {
  type Envelope = Awaited<ReturnType<typeof apiClient.listBotChatRows>>
  const key = botChatRowsOptions(chatId).queryKey
  const current = client.getQueryData<Envelope>(key)
  if (!current) {
    await client.invalidateQueries({ queryKey: key })
    return
  }
  const latestUpdatedSeq = current.data.latestUpdatedSeq
  const response = await apiClient.listBotChatRows(chatId, { afterUpdatedSeq: latestUpdatedSeq, limit: 200 })
  if (response.data.items.length === 0 && response.data.latestUpdatedSeq <= latestUpdatedSeq) return
  client.setQueryData<Envelope>(key, (previous) => {
    if (!previous) return response
    return {
      ...previous,
      data: {
        items: mergeChatRows(previous.data.items, response.data.items),
        hasMore: previous.data.hasMore,
        latestUpdatedSeq: Math.max(previous.data.latestUpdatedSeq, response.data.latestUpdatedSeq),
      },
    }
  })
}

/**
 * 向前加载更早的会话记录行并合并进当前缓存，保持后续增量同步游标不变。
 * @param client React Query 客户端。
 * @param chatId 目标会话标识。
 * @returns 是否成功拉取到更多历史。
 */
export async function loadEarlierBotChatRows(client: QueryClient, chatId: string): Promise<boolean> {
  type Envelope = Awaited<ReturnType<typeof apiClient.listBotChatRows>>
  const key = botChatRowsOptions(chatId).queryKey
  const current = client.getQueryData<Envelope>(key)
  const earliestSeq = current?.data.items[0]?.seq
  if (!current || !earliestSeq || !current.data.hasMore) return false
  const response = await apiClient.listBotChatRows(chatId, { beforeSeq: earliestSeq, limit: 80 })
  client.setQueryData<Envelope>(key, (previous) => {
    if (!previous) return response
    return {
      ...previous,
      data: {
        items: mergeChatRows(previous.data.items, response.data.items),
        hasMore: response.data.hasMore,
        latestUpdatedSeq: Math.max(previous.data.latestUpdatedSeq, response.data.latestUpdatedSeq),
      },
    }
  })
  return response.data.items.length > 0
}
