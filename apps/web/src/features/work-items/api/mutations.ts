import { createIdempotencyKey, type ApiBody } from '@dev-ops/api-client'
import { apiClient } from '@/shared/api/client'

/**
 * 判断当前团队角色是否具备修改统一事项的前端写权限（服务端仍独立鉴权）。
 * @param role 团队成员角色。
 * @returns admin 或 developer 返回 true。
 */
export function canWriteWorkItems(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'developer'
}

/**
 * 封装统一事项的写操作调用，自动附带一次性幂等键。
 */
export const workItemMutations = {
  create: (projectId: string, body: ApiBody<'/api/v1/projects/{projectId}/work-items', 'post'>) =>
    apiClient.createWorkItem(projectId, body, { idempotencyKey: createIdempotencyKey() }),
  update: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/update', 'post'>) =>
    apiClient.updateWorkItem(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
  start: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/start', 'post'>) =>
    apiClient.startWorkItem(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
  submitVerification: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/submit', 'post'>) =>
    apiClient.submitWorkItemVerification(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
  review: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/review', 'post'>) =>
    apiClient.reviewWorkItem(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
  reopen: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/reopen', 'post'>) =>
    apiClient.reopenWorkItem(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
  cancel: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/cancel', 'post'>) =>
    apiClient.cancelWorkItem(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
  restore: (workItemId: string, body: ApiBody<'/api/v1/work-items/{workItemId}/restore', 'post'>) =>
    apiClient.restoreWorkItem(workItemId, body, { idempotencyKey: createIdempotencyKey() }),
}
