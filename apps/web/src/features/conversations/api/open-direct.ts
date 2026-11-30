import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { apiClient } from '@/shared/api/client'
import { botChatDetailOptions, chatsQueryKey } from './queries'

/**
 * 打开或创建当前用户与指定智能体的唯一长期私聊，并刷新左侧会话列表。
 * @param teamId 智能体所属团队。
 * @param skillId 进入私聊时可预填引用的技能标识。
 * @returns 接收智能体标识的请求及提交状态；失败时由调用方展示错误。
 */
export function useOpenDirectConversation(teamId: string, skillId?: string) {
  const client = useQueryClient()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: (botId: string) => apiClient.openBotDm(teamId, { botId }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async (response) => {
      const { id } = response.data
      client.setQueryData(botChatDetailOptions(id).queryKey, response)
      void client.invalidateQueries({ queryKey: [...chatsQueryKey, teamId] })
      const search = skillId ? `?${new URLSearchParams({ skill: skillId })}` : ''
      await navigate(`/collaboration/${id}${search}`, { flushSync: true })
    },
  })
}
