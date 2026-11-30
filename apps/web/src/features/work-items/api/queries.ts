import { queryOptions } from '@tanstack/react-query'
import { apiClient } from '@/shared/api/client'
import type { WorkItemListQuery } from '../model/types'

/**
 * 统一事项列表查询配置，缓存键与筛选条件严格对应。
 * @param projectId 项目 ID。
 * @param query 类型、状态、搜索与分页筛选条件。
 * @returns TanStack Query 查询选项。
 */
export function workItemListQueryOptions(projectId: string, query: WorkItemListQuery = {}) {
  return queryOptions({
    queryKey: ['work-items', 'list', projectId, query],
    queryFn: ({ signal }) => apiClient.listWorkItems(projectId, query, { signal }),
    enabled: Boolean(projectId),
  })
}

/**
 * 统一事项详情查询配置。
 * @param workItemId 事项 ID。
 * @returns TanStack Query 查询选项。
 */
export function workItemQueryOptions(workItemId: string) {
  return queryOptions({
    queryKey: ['work-items', 'detail', workItemId],
    queryFn: ({ signal }) => apiClient.getWorkItem(workItemId, { signal }),
    enabled: Boolean(workItemId),
  })
}
