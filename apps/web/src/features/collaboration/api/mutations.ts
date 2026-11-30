import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { apiClient } from '@/shared/api/client'
import type { CollabTarget } from './queries'

/**
 * 追加评论并刷新对应事项评论列表。
 * @param target 协作目标类型（work_item）。
 * @param targetId 事项 ID。
 * @returns 提交评论的 mutation 对象。
 */
export function useAddComment(target: CollabTarget, targetId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (bodyMarkdown: string) =>
      apiClient.addWorkItemComment(targetId, { bodyMarkdown }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['collaboration', 'comments', target, targetId] }),
  })
}
