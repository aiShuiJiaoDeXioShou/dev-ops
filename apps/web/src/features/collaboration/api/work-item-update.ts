import type { QueryClient } from '@tanstack/react-query'
import { RequestError, type ApiBody } from '@dev-ops/api-client'
import { apiClient } from '@/shared/api/client'

type WorkItemUpdate = {
  id: string
  body: ApiBody<'/api/v1/work-items/{workItemId}/update', 'post'>
}

/**
 * 保存事项详情中的局部编辑并同步详情、列表及操作记录缓存。
 * @param client 当前应用的查询缓存。
 * @param update 事项标识、当前版本号及本次修改字段。
 * @returns 事项保存并完成缓存同步后结束的 Promise。
 * @throws 请求或业务校验失败时向调用方传递错误；版本冲突时自动刷新详情缓存。
 */
export async function saveWorkItemUpdate(client: QueryClient, update: WorkItemUpdate): Promise<void> {
  const detailKey = ['work-items', 'detail', update.id]
  try {
    const result = await apiClient.updateWorkItem(update.id, update.body)
    await client.cancelQueries({ queryKey: detailKey })
    client.setQueryData(detailKey, result)
    await Promise.all([
      client.invalidateQueries({ queryKey: ['work-items', 'list', result.data.projectId] }),
      client.invalidateQueries({ queryKey: ['collaboration', 'activities', 'work_item', update.id] }),
      client.invalidateQueries({ queryKey: ['projects', 'activity'] }),
    ])
  } catch (cause) {
    if (cause instanceof RequestError && cause.serverCode === 'VERSION_CONFLICT') {
      await client.invalidateQueries({ queryKey: detailKey })
    }
    throw cause
  }
}
