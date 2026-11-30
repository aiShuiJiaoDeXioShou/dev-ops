import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { projectRepositoriesQueryOptions } from '@/features/code/api/queries'
import { Button } from '@/shared/ui/controls/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/controls/dialog'
import { FormField } from '@/shared/ui/controls/form-field'
import { Input } from '@/shared/ui/controls/input'
import { Select } from '@/shared/ui/controls/select'
import { Textarea } from '@/shared/ui/controls/textarea'
import { useToast } from '@/shared/ui/toast'
import { toolCapabilitiesQueryOptions } from '../api/queries'

type CommentTarget = 'work_item' | 'remote_issue' | 'remote_pull_request'

/**
 * 事项详情的远端写动作：创建远端 Issue 并关联当前事项、添加本地或远端评论。
 * @param props 项目/事项标识与写权限标记。
 * @returns 按能力显示的入口按钮；未授权时不渲染。
 */
export function RemoteWorkItemActions({
  projectId,
  workItemId,
  canWrite,
}: {
  projectId: string
  workItemId: string
  canWrite: boolean
}) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const capabilities = useQuery(toolCapabilitiesQueryOptions(projectId))
  const repositories = useQuery(projectRepositoriesQueryOptions(projectId))
  const [issueOpen, setIssueOpen] = useState(false)
  const [commentOpen, setCommentOpen] = useState(false)
  const [repositoryId, setRepositoryId] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [remoteNumber, setRemoteNumber] = useState('')
  const [commentTarget, setCommentTarget] = useState<CommentTarget>('work_item')

  const granted = new Set(
    (capabilities.data?.data.capabilities ?? []).filter((item) => item.granted).map((item) => item.capability),
  )
  const canCreateIssue = canWrite && granted.has('create_issue')
  const canComment = granted.has('add_comment')
  const repositoryItems = repositories.data?.data ?? []

  const createIssue = useMutation({
    mutationFn: () =>
      apiClient.createRemoteIssue(projectId, {
        repositoryId,
        workItemId,
        title,
        body,
      }),
    onSuccess: async () => {
      setIssueOpen(false)
      setTitle('')
      setBody('')
      await queryClient.invalidateQueries({ queryKey: ['work-items', 'detail', workItemId] })
      showToast('远端 Issue 已创建并关联', 'success')
    },
    onError: (error: unknown) => showToast(describeRequestError(error).description, 'error'),
  })

  const addComment = useMutation({
    mutationFn: () =>
      apiClient.addToolComment(projectId, {
        targetType: commentTarget,
        ...(commentTarget === 'work_item' ? { targetId: workItemId } : {}),
        ...(commentTarget !== 'work_item' ? { repositoryId, remoteNumber: Number(remoteNumber) } : {}),
        body,
      }),
    onSuccess: async () => {
      setCommentOpen(false)
      setBody('')
      setRemoteNumber('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['work-items', 'detail', workItemId] }),
        queryClient.invalidateQueries({ queryKey: ['collaboration', 'comments', 'work_item', workItemId] }),
      ])
      showToast('评论已提交', 'success')
    },
    onError: (error: unknown) => showToast(describeRequestError(error).description, 'error'),
  })

  if (!canCreateIssue && !canComment) return null

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canCreateIssue ? (
        <Button type="button" size="sm" variant="outline" onClick={() => setIssueOpen(true)}>
          创建远端 Issue
        </Button>
      ) : null}
      {canComment ? (
        <Button type="button" size="sm" variant="outline" onClick={() => setCommentOpen(true)}>
          写工具评论
        </Button>
      ) : null}

      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>创建远端 Issue</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <FormField label="仓库" required>
              <Select value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
                <option value="">请选择仓库</option>
                {repositoryItems.map((repository) => (
                  <option key={repository.id} value={repository.id}>
                    {repository.namespace}/{repository.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="标题" required>
              <Input value={title} onChange={(event) => setTitle(event.target.value)} />
            </FormField>
            <FormField label="正文">
              <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={6} />
            </FormField>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setIssueOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              onClick={() => createIssue.mutate()}
              disabled={createIssue.isPending || !repositoryId || title.trim().length === 0}
            >
              {createIssue.isPending ? '提交中…' : '创建并关联'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={commentOpen} onOpenChange={setCommentOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加评论</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <FormField label="评论目标" required>
              <Select
                value={commentTarget}
                onChange={(event) => {
                  const value = event.target.value
                  if (value === 'work_item' || value === 'remote_issue' || value === 'remote_pull_request') {
                    setCommentTarget(value)
                  }
                }}
              >
                <option value="work_item">本地事项讨论</option>
                <option value="remote_issue">远端 Issue</option>
                <option value="remote_pull_request">远端 PR</option>
              </Select>
            </FormField>
            {commentTarget !== 'work_item' ? (
              <>
                <FormField label="仓库" required>
                  <Select value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
                    <option value="">请选择仓库</option>
                    {repositoryItems.map((repository) => (
                      <option key={repository.id} value={repository.id}>
                        {repository.namespace}/{repository.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="远端编号" required>
                  <Input
                    value={remoteNumber}
                    onChange={(event) => setRemoteNumber(event.target.value)}
                    inputMode="numeric"
                  />
                </FormField>
              </>
            ) : null}
            <FormField label="正文" required>
              <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={6} />
            </FormField>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setCommentOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              onClick={() => addComment.mutate()}
              disabled={
                addComment.isPending ||
                body.trim().length === 0 ||
                (commentTarget !== 'work_item' && (!repositoryId || !remoteNumber))
              }
            >
              {addComment.isPending ? '提交中…' : '提交评论'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
