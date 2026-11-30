import { queryOptions } from '@tanstack/react-query'
import { apiClient } from '@/shared/api/client'

/** 协作记录支持的目标类型；需求与 Bug 合并后统一为 work_item。 */
export type CollabTarget = 'work_item'

/**
 * 评论列表查询选项。
 * @param target 协作目标类型（work_item）。
 * @param targetId 事项 ID。
 * @param page 页码，默认 1。
 * @param pageSize 每页条数，默认 50。
 * @returns TanStack Query 查询配置。
 */
export function commentsQueryOptions(target: CollabTarget, targetId: string, page = 1, pageSize = 50) {
  return queryOptions({
    queryKey: ['collaboration', 'comments', target, targetId, page, pageSize],
    queryFn: ({ signal }) => apiClient.listWorkItemComments(targetId, { page, pageSize }, { signal }),
    enabled: Boolean(targetId),
  })
}

/**
 * 活动时间线查询选项。
 * @param target 协作目标类型（work_item）。
 * @param targetId 事项 ID。
 * @param page 页码，默认 1。
 * @param pageSize 每页条数，默认 50。
 * @returns TanStack Query 查询配置。
 */
export function activitiesQueryOptions(target: CollabTarget, targetId: string, page = 1, pageSize = 50) {
  return queryOptions({
    queryKey: ['collaboration', 'activities', target, targetId, page, pageSize],
    queryFn: ({ signal }) => apiClient.listWorkItemActivities(targetId, { page, pageSize }, { signal }),
    enabled: Boolean(targetId),
  })
}
