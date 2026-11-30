import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isBusinessError, type ApiBody } from '@dev-ops/api-client'
import { AttachmentField } from '@/features/attachments/ui/attachment-field'
import { describeAttachmentError } from '@/features/attachments/lib/errors'
import { doneAttachmentIds, hasUnfinishedAttachments, toPendingAttachments } from '@/features/attachments/lib/pending'
import type { PendingAttachment } from '@/features/attachments/model/types'
import { teamMembersQueryOptions } from '@/features/identity/api/team-queries'
import { toMemberOption } from '@/features/identity/model/team-member'
import { describeRequestError } from '@/shared/api/errors'
import { Button } from '@/shared/ui/controls/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFormBody,
  DialogFormFooter,
  DialogFormHeader,
  DialogTitle,
} from '@/shared/ui/controls/dialog'
import { FormField } from '@/shared/ui/controls/form-field'
import { Input } from '@/shared/ui/controls/input'
import { MemberSelect } from '@/shared/ui/controls/member-select'
import { Switch } from '@/shared/ui/controls/switch'
import { Textarea } from '@/shared/ui/controls/textarea'
import { useToast } from '@/shared/ui/toast'
import { workItemMutations } from '../api/mutations'
import { WORK_ITEM_TYPE_LABELS } from '../model/labels'
import type { WorkItemDetail, WorkItemType } from '../model/types'

type CreateBody = ApiBody<'/api/v1/projects/{projectId}/work-items', 'post'>
type UpdateBody = ApiBody<'/api/v1/work-items/{workItemId}/update', 'post'>

const ITEM_TYPES: readonly WorkItemType[] = ['feature', 'bug', 'chore']
const BUG_TEMPLATE = '## 现象\n\n\n## 预期\n\n\n## 复现步骤\n1. '

interface WorkItemFormProps {
  /** 所属项目 ID。 */
  projectId: string
  /** 所属团队 ID（用于加载可选成员）。 */
  teamId: string
  /** 当前登录用户 ID。 */
  currentUserId: string
  /** 弹窗开关状态。 */
  open: boolean
  /** 弹窗开关变化回调。 */
  onOpenChange: (open: boolean) => void
  /** 关闭后焦点归还回调。 */
  onCloseAutoFocus?: (event: Event) => void
  /** 创建时的默认类型。 */
  defaultType?: WorkItemType
  /** 编辑模式传入的既有事项详情；缺省为新建模式。 */
  item?: WorkItemDetail | null
  /** 保存成功回调，返回事项 ID。 */
  onSaved?: (workItemId: string) => void
}

/**
 * 统一事项创建与编辑表单弹窗；去除复杂的多负责人/排期/模板，保留类型、标题、正文、负责人与背景附件。
 * @param props 项目、团队、开关状态、编辑对象与回调。
 * @returns 轻量表单弹窗；失败时保留用户输入与已上传附件。
 */
export function WorkItemForm({
  projectId,
  teamId,
  currentUserId,
  open,
  onOpenChange,
  onCloseAutoFocus,
  defaultType = 'feature',
  item,
  onSaved,
}: WorkItemFormProps) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const members = useQuery(teamMembersQueryOptions(teamId))

  const [type, setType] = useState<WorkItemType>(defaultType)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [assigneeUserId, setAssigneeUserId] = useState<string>('')
  const [startImmediately, setStartImmediately] = useState(false)
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const [titleError, setTitleError] = useState('')
  const [attachmentError, setAttachmentError] = useState('')
  const [error, setError] = useState('')

  const titleRef = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const descId = useId()
  const assigneeId = useId()
  const startId = useId()

  useEffect(() => {
    if (!open) return
    setType(item?.type ?? defaultType)
    setTitle(item?.title ?? '')
    setDescription(item?.descriptionMarkdown ?? '')
    setAssigneeUserId(item?.assignee?.userId ?? '')
    setStartImmediately(false)
    // 编辑上下文附件时仅展示 stage=context 附件，保护验证截图不被误删。
    const contextAttachments = (item?.attachments ?? []).filter((att) => att.stage === 'context')
    setAttachments(toPendingAttachments(contextAttachments))
    setTitleError('')
    setAttachmentError('')
    setError('')
  }, [open, item, defaultType])

  const mutation = useMutation({
    mutationFn: async () => {
      const trimmedTitle = title.trim()
      const trimmedDesc = description.trim()
      const attachmentIds = doneAttachmentIds(attachments)
      if (item) {
        const body: UpdateBody = {
          version: item.version,
          type,
          title: trimmedTitle,
          descriptionMarkdown: trimmedDesc ? trimmedDesc : null,
          assigneeUserId: assigneeUserId || null,
          attachmentIds,
        }
        return workItemMutations.update(item.id, body)
      }
      const body: CreateBody = {
        type,
        title: trimmedTitle,
        ...(trimmedDesc ? { descriptionMarkdown: trimmedDesc } : {}),
        ...(assigneeUserId ? { assigneeUserId } : {}),
        ...(startImmediately ? { status: 'in_progress' } : {}),
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      }
      return workItemMutations.create(projectId, body)
    },
    onSuccess: async (response) => {
      queryClient.setQueryData(['work-items', 'detail', response.data.id], response)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['work-items', 'list', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['collaboration', 'activities', 'work_item', response.data.id] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
      ])
      showToast(item ? '事项已更新。' : '事项已创建。', 'success')
      onOpenChange(false)
      onSaved?.(response.data.id)
    },
    onError: (cause: unknown) => {
      const text = isBusinessError(cause)
        ? describeRequestError(cause).description
        : describeAttachmentError(cause) || '保存失败，请重试。'
      setError(text)
    },
  })

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    setTitleError('')
    setAttachmentError('')
    setError('')
    if (!title.trim()) {
      setTitleError('请填写事项标题。')
      titleRef.current?.focus()
      return
    }
    if (hasUnfinishedAttachments(attachments)) {
      setAttachmentError('附件仍在上传或上传失败，请等待完成或移除后再保存。')
      return
    }
    mutation.mutate()
  }

  const memberOptions = (members.data?.data ?? []).map(toMemberOption).filter((member) => member.available)

  return (
    <Dialog open={open} onOpenChange={(next) => !mutation.isPending && onOpenChange(next)}>
      <DialogContent
        layout="form"
        className="dialog-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (mutation.isPending) event.preventDefault()
        }}
      >
        <DialogFormHeader>
          <DialogTitle>{item ? `编辑事项 #${item.number}` : '新建事项'}</DialogTitle>
          <DialogDescription>
            {item ? '修改事项基本信息与背景附件，已绑定的验证截图会自动保留。' : '快速记录需求、Bug 或杂项任务。'}
          </DialogDescription>
        </DialogFormHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogFormBody className="space-y-5">
            <div className="space-y-2">
              <span className="block text-sm font-medium">事项类型</span>
              <div className="segments" role="group" aria-label="事项类型">
                {ITEM_TYPES.map((option) => (
                  <Button
                    key={option}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={type === option}
                    disabled={mutation.isPending}
                    className={`segment rounded-none${type === option ? ' active' : ''}`}
                    onClick={() => setType(option)}
                  >
                    {WORK_ITEM_TYPE_LABELS[option]}
                  </Button>
                ))}
              </div>
            </div>

            <FormField label="标题" htmlFor={titleId} required error={titleError || null}>
              <Input
                ref={titleRef}
                id={titleId}
                maxLength={200}
                placeholder={type === 'bug' ? '简述缺陷现象，如：登录页在弱网下重复提交' : '简述要做的事项…'}
                value={title}
                disabled={mutation.isPending}
                onChange={(event) => {
                  setTitle(event.target.value)
                  if (titleError) setTitleError('')
                }}
              />
            </FormField>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={descId} className="text-sm font-medium">
                  描述（支持 Markdown，可选）
                </label>
                {type === 'bug' && !description.trim() && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={mutation.isPending}
                    onClick={() => setDescription(BUG_TEMPLATE)}
                  >
                    插入 Bug 模板
                  </Button>
                )}
              </div>
              <Textarea
                id={descId}
                rows={6}
                placeholder={
                  type === 'bug'
                    ? '可点击右上角插入「现象 / 预期 / 复现步骤」模板…'
                    : '写清楚范围、验收点或相关链接（可选）…'
                }
                value={description}
                disabled={mutation.isPending}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>

            <FormField label="负责人（可选）" htmlFor={assigneeId}>
              <MemberSelect
                id={assigneeId}
                value={assigneeUserId}
                selectedDetail={item?.assignee ?? null}
                options={memberOptions}
                currentUserId={currentUserId}
                loading={members.isPending}
                error={members.isError ? describeRequestError(members.error).description : null}
                onRetry={() => void members.refetch()}
                disabled={mutation.isPending}
                collisionBoundary={null}
                onValueChange={setAssigneeUserId}
              />
            </FormField>

            {!item && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
                <label htmlFor={startId} className="cursor-pointer space-y-0.5 text-sm">
                  <span className="block font-medium">创建并直接开始</span>
                  <span className="block text-xs text-muted-foreground">
                    初始状态设为「进行中」，适合立即着手处理的改动
                  </span>
                </label>
                <Switch
                  id={startId}
                  checked={startImmediately}
                  disabled={mutation.isPending}
                  onCheckedChange={setStartImmediately}
                />
              </div>
            )}

            <AttachmentField
              projectId={projectId}
              stage="context"
              label="背景与设计稿附件"
              value={attachments}
              onChange={setAttachments}
              error={attachmentError || null}
              editing={Boolean(item)}
              disabled={mutation.isPending}
            />

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogFormBody>
          <DialogFormFooter>
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : item ? '保存修改' : '创建事项'}
            </Button>
          </DialogFormFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
