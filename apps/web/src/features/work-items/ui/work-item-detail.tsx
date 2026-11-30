import { useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react'
import { removeAttachment } from '@/features/attachments/api/attachments-api'
import { describeAttachmentError } from '@/features/attachments/lib/errors'
import type { AttachmentSummary } from '@/features/attachments/model/types'
import { AttachmentList } from '@/features/attachments/ui/attachment-list'
import { WorkItemCodeReferences } from '@/features/code/ui/code-reference-card'
import { saveWorkItemUpdate } from '@/features/collaboration/api/work-item-update'
import { ActivityTimeline } from '@/features/collaboration/ui/activity-timeline'
import { CommentForm } from '@/features/collaboration/ui/comment-form'
import { CommentList } from '@/features/collaboration/ui/comment-list'
import { WorkItemDetailTabs } from '@/features/collaboration/ui/work-item-detail-tabs'
import { WorkItemLinks } from '@/features/collaboration/ui/work-item-links'
import { WorkItemOwnerField } from '@/features/collaboration/ui/work-item-owner-field'
import { useSession } from '@/features/identity/model/session'
import { projectQueryOptions } from '@/features/projects/api/queries'
import { RemoteWorkItemActions } from '@/features/tools/ui/remote-work-item-actions'
import { describeRequestError } from '@/shared/api/errors'
import { formatDateTime } from '@/shared/lib/format'
import { Markdown } from '@/shared/lib/markdown'
import { cn } from '@/shared/lib/utils'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import { Checkbox } from '@/shared/ui/controls/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui/controls/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/shared/ui/controls/dropdown-menu'
import { FormField } from '@/shared/ui/controls/form-field'
import { Input } from '@/shared/ui/controls/input'
import { TabsContent } from '@/shared/ui/controls/tabs'
import { Textarea } from '@/shared/ui/controls/textarea'
import { WorkItemDetailSheet } from '@/shared/ui/controls/work-item-detail-sheet'
import { DetailSheetSkeleton } from '@/shared/ui/page-skeleton'
import { PageError } from '@/shared/ui/page-state'
import { StatusBadge } from '@/shared/ui/status-badge'
import { useToast } from '@/shared/ui/toast'
import { canWriteWorkItems, workItemMutations } from '../api/mutations'
import { workItemQueryOptions } from '../api/queries'
import { WORK_ITEM_STATUS_LABELS, WORK_ITEM_TYPE_LABELS, workItemStatusTone } from '../model/labels'
import type { WorkItemChecklistItem, WorkItemDetail } from '../model/types'
import { WorkItemForm } from './work-item-form'
import { WorkItemStatusBar } from './work-item-status-bar'
import { WorkItemSubmitDialog } from './work-item-submit-dialog'
import { WorkItemVerificationCard } from './work-item-verification-card'

const COLLAB_TABS = [
  ['comments', '评论'],
  ['activities', '操作记录'],
] as const

/**
 * 轻量扁平待办清单：支持内联勾选、追加与删除，直接复用统一事项更新接口。
 */
function WorkItemChecklistSection({ item, canWrite }: { item: WorkItemDetail; canWrite: boolean }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [draftTitle, setDraftTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const saveChecklist = async (next: WorkItemChecklistItem[]) => {
    setSaving(true)
    setError('')
    try {
      await saveWorkItemUpdate(queryClient, {
        id: item.id,
        body: { version: item.version, checklist: next },
      })
    } catch (cause) {
      const msg = describeRequestError(cause).description
      setError(msg)
      showToast(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = (entryId: string, checked: boolean) => {
    const next = item.checklist.map((entry) => (entry.id === entryId ? { ...entry, done: checked } : entry))
    void saveChecklist(next)
  }

  const handleRemove = (entryId: string) => {
    const next = item.checklist.filter((entry) => entry.id !== entryId)
    void saveChecklist(next)
  }

  const handleAdd = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = draftTitle.trim()
    if (!trimmed) return
    const existingIds = new Set(item.checklist.map((entry) => entry.id))
    let seq = item.checklist.length + 1
    while (existingIds.has(`t${seq}`)) seq += 1
    const next: WorkItemChecklistItem[] = [...item.checklist, { id: `t${seq}`, title: trimmed, done: false }]
    setDraftTitle('')
    void saveChecklist(next)
  }

  const doneCount = item.checklist.filter((entry) => entry.done).length

  if (item.checklist.length === 0 && !canWrite) return null

  return (
    <section className="space-y-2.5" aria-label="待办清单">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          待办清单
          {item.checklist.length > 0 && (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              {doneCount}/{item.checklist.length}
            </span>
          )}
        </h3>
      </div>

      {item.checklist.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {item.checklist.map((entry) => (
            <li key={entry.id} className="flex items-center gap-2.5 px-3 py-2 text-sm">
              <Checkbox
                id={`chk-${item.id}-${entry.id}`}
                checked={entry.done}
                disabled={!canWrite || saving}
                onCheckedChange={(checked) => handleToggle(entry.id, checked === true)}
              />
              <label
                htmlFor={`chk-${item.id}-${entry.id}`}
                className={cn(
                  'min-w-0 flex-1 cursor-pointer wrap-anywhere',
                  entry.done && 'text-muted-foreground line-through',
                )}
              >
                {entry.title}
              </label>
              {canWrite && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="work-item-icon-button"
                  aria-label={`移除待办 ${entry.title}`}
                  disabled={saving}
                  onClick={() => handleRemove(entry.id)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canWrite && item.checklist.length < 50 && (
        <form onSubmit={handleAdd} className="flex items-center gap-2">
          <Input
            aria-label="新增待办事项"
            placeholder="添加一条待办，按回车保存…"
            maxLength={200}
            value={draftTitle}
            disabled={saving}
            onChange={(event) => setDraftTitle(event.target.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={saving || !draftTitle.trim()}>
            <Plus className="size-4" aria-hidden="true" />
            添加
          </Button>
        </form>
      )}

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

/**
 * 统一事项详情右侧浮层：首屏直出 4 步进度栏、验证证据与截图画廊，其下按需展示正文、清单、附件、代码/事项关联与讨论。
 * @param props 事项 ID 及关闭回调。
 * @returns 支持全屏展开、键盘关闭与焦点归还的详情浮层。
 */
export function WorkItemDetailPane({ workItemId, onClose }: { workItemId: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const { user, role } = useSession()
  const { showToast } = useToast()

  const query = useQuery(workItemQueryOptions(workItemId))
  const project = useQuery({
    ...projectQueryOptions(query.data?.data.projectId ?? ''),
    enabled: Boolean(query.data?.data.projectId),
  })

  const [editOpen, setEditOpen] = useState(false)
  const [submitState, setSubmitState] = useState<{ open: boolean; draft: boolean }>({ open: false, draft: false })
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectNote, setRejectNote] = useState('')
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [attachmentError, setAttachmentError] = useState('')
  const [statusError, setStatusError] = useState('')

  const headingRef = useRef<HTMLHeadingElement>(null)
  const returnFocusRef = useRef<HTMLButtonElement | null>(null)
  const rejectNoteId = useId()
  const cancelReasonId = useId()

  const canWrite = canWriteWorkItems(role)

  const syncAfterTransition = async (detail: WorkItemDetail) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['work-items', 'list', detail.projectId] }),
      queryClient.invalidateQueries({ queryKey: ['collaboration', 'activities', 'work_item', detail.id] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
    ])
  }

  const transitionMutation = useMutation({
    mutationFn: async (
      action:
        | { kind: 'start' }
        | { kind: 'approve' }
        | { kind: 'reject'; note: string }
        | { kind: 'reopen' }
        | { kind: 'cancel'; reason: string }
        | { kind: 'restore' },
    ) => {
      const version = query.data?.data.version ?? 0
      switch (action.kind) {
        case 'start':
          return workItemMutations.start(workItemId, { version })
        case 'approve':
          return workItemMutations.review(workItemId, { version, decision: 'approve' })
        case 'reject':
          return workItemMutations.review(workItemId, {
            version,
            decision: 'reject',
            ...(action.note.trim() ? { note: action.note.trim() } : {}),
          })
        case 'reopen':
          return workItemMutations.reopen(workItemId, { version })
        case 'cancel':
          return workItemMutations.cancel(workItemId, {
            version,
            ...(action.reason.trim() ? { reason: action.reason.trim() } : {}),
          })
        case 'restore':
          return workItemMutations.restore(workItemId, { version })
      }
    },
    onSuccess: async (response, variables) => {
      setStatusError('')
      queryClient.setQueryData(['work-items', 'detail', workItemId], response)
      await syncAfterTransition(response.data)
      if (variables.kind === 'reject') {
        setRejectOpen(false)
        setRejectNote('')
        showToast('已打回修改，事项回到进行中。', 'success')
      } else if (variables.kind === 'cancel') {
        setCancelOpen(false)
        setCancelReason('')
        showToast('事项已取消。', 'success')
      } else if (variables.kind === 'approve') {
        showToast('验收通过，事项已完成。', 'success')
      } else if (variables.kind === 'start') {
        showToast('已开始处理。', 'success')
      } else if (variables.kind === 'reopen') {
        showToast('事项已重新打开。', 'success')
      } else if (variables.kind === 'restore') {
        showToast('事项已恢复到待办。', 'success')
      }
    },
    onError: (cause: unknown) => {
      const msg = describeRequestError(cause).description
      setStatusError(msg)
      showToast(msg, 'error')
    },
  })

  const removeAttachmentMutation = useMutation({
    mutationFn: (attachment: AttachmentSummary) => removeAttachment(attachment.id),
    onSuccess: async () => {
      setAttachmentError('')
      await queryClient.invalidateQueries({ queryKey: ['work-items', 'detail', workItemId] })
      showToast('附件已删除。', 'success')
    },
    onError: (cause: unknown) => setAttachmentError(describeAttachmentError(cause)),
  })

  const restoreFocus = (event: Event) => {
    const target = returnFocusRef.current?.isConnected ? returnFocusRef.current : headingRef.current
    if (!target) return
    event.preventDefault()
    target.focus({ preventScroll: true })
  }

  if (query.isPending) {
    return (
      <WorkItemDetailSheet label="事项详情" onClose={onClose}>
        <DetailSheetSkeleton showTimeline propertyRows={3} label="事项详情加载中" />
      </WorkItemDetailSheet>
    )
  }

  if (query.isError || !query.data) {
    const described = describeRequestError(query.error)
    return (
      <WorkItemDetailSheet label="事项详情" onClose={onClose}>
        <PageError
          title="事项加载失败"
          description={described.description}
          requestId={described.requestId}
          onRetry={() => void query.refetch()}
        />
      </WorkItemDetailSheet>
    )
  }

  const detail = query.data.data
  const verificationAttachments = detail.attachments.filter((att) => att.stage === 'verification')
  const contextAttachments = detail.attachments.filter((att) => att.stage !== 'verification')

  const canDeleteAttachment = (attachment: AttachmentSummary) =>
    role !== 'viewer' &&
    (role === 'admin' || attachment.uploadedBy.userId === user.id || project.data?.data.owner.userId === user.id)

  return (
    <WorkItemDetailSheet
      label="事项详情"
      onClose={onClose}
      heading={
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono font-medium">#{detail.number}</span>
              <Badge variant={detail.type === 'bug' ? 'destructive' : 'secondary'}>
                {WORK_ITEM_TYPE_LABELS[detail.type]}
              </Badge>
              <StatusBadge tone={workItemStatusTone(detail.status)}>
                {WORK_ITEM_STATUS_LABELS[detail.status]}
              </StatusBadge>
              <span>更新于 {formatDateTime(detail.updatedAt)}</span>
            </div>
            <h2 ref={headingRef} tabIndex={-1} className="text-lg leading-6 font-semibold wrap-anywhere">
              {detail.title}
            </h2>
          </div>

          {canWrite && (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="work-item-edit-button"
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget
                  setEditOpen(true)
                }}
              >
                <Pencil aria-hidden="true" />
                编辑
              </Button>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="work-item-icon-button"
                    aria-label="更多事项操作"
                  >
                    <Ellipsis aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {detail.status !== 'cancelled' && detail.status !== 'done' && (
                    <DropdownMenuItem onSelect={() => setSubmitState({ open: true, draft: true })}>
                      补充验证记录
                    </DropdownMenuItem>
                  )}
                  {detail.status !== 'cancelled' ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive"
                        onSelect={() => {
                          setCancelReason('')
                          setCancelOpen(true)
                        }}
                      >
                        取消事项
                      </DropdownMenuItem>
                    </>
                  ) : (
                    <DropdownMenuItem onSelect={() => transitionMutation.mutate({ kind: 'restore' })}>
                      恢复事项
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </header>
      }
    >
      <div className="work-item-detail-content space-y-6">
        <WorkItemStatusBar
          item={detail}
          canWrite={canWrite}
          isPending={transitionMutation.isPending}
          error={statusError}
          onStart={() => transitionMutation.mutate({ kind: 'start' })}
          onOpenSubmit={(draft = false) => setSubmitState({ open: true, draft })}
          onApprove={() => transitionMutation.mutate({ kind: 'approve' })}
          onOpenReject={() => {
            setRejectNote('')
            setRejectOpen(true)
          }}
          onReopen={() => transitionMutation.mutate({ kind: 'reopen' })}
          onRestore={() => transitionMutation.mutate({ kind: 'restore' })}
        />

        <WorkItemVerificationCard
          verifications={detail.verifications}
          verificationAttachments={verificationAttachments}
        />

        <dl className="detail-properties">
          <WorkItemOwnerField
            teamId={detail.teamId}
            label="负责人"
            owner={detail.assignee}
            onSave={
              canWrite
                ? (userId) =>
                    saveWorkItemUpdate(queryClient, {
                      id: detail.id,
                      body: { version: detail.version, assigneeUserId: userId },
                    })
                : undefined
            }
          />
          <div>
            <dt className="text-xs text-muted-foreground">创建时间</dt>
            <dd className="mt-1 text-sm">{formatDateTime(detail.createdAt)}</dd>
          </div>
        </dl>

        <section className="space-y-2" aria-label="事项描述">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">描述</h3>
            {canWrite && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="work-item-edit-button"
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget
                  setEditOpen(true)
                }}
              >
                <Pencil aria-hidden="true" />
                编辑描述
              </Button>
            )}
          </div>
          {detail.descriptionMarkdown ? (
            <div className="detail-markdown text-sm">
              <Markdown>{detail.descriptionMarkdown}</Markdown>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">暂无详细描述。</p>
          )}
        </section>

        <WorkItemChecklistSection item={detail} canWrite={canWrite} />

        <section className="space-y-2" aria-label="背景与设计稿附件">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">背景与设计稿附件</h3>
            {canWrite && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="work-item-edit-button"
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget
                  setEditOpen(true)
                }}
              >
                <Plus aria-hidden="true" />
                管理附件
              </Button>
            )}
          </div>
          <AttachmentList
            attachments={contextAttachments}
            canDelete={canDeleteAttachment}
            onDelete={(attachment) => removeAttachmentMutation.mutate(attachment)}
            deletingId={removeAttachmentMutation.isPending ? (removeAttachmentMutation.variables?.id ?? null) : null}
            deleteError={attachmentError}
          />
        </section>

        <WorkItemCodeReferences
          id={detail.id}
          projectId={detail.projectId}
          references={detail.linkedCodeReferences}
          canWrite={canWrite}
        />

        <WorkItemLinks
          projectId={detail.projectId}
          workItemId={detail.id}
          version={detail.version}
          items={detail.linkedItems}
          canWrite={canWrite}
        />

        <RemoteWorkItemActions projectId={detail.projectId} workItemId={detail.id} canWrite={canWrite} />

        <WorkItemDetailTabs label="评论与操作记录" tabs={COLLAB_TABS} defaultValue="comments">
          <TabsContent value="comments" className="space-y-4 pt-4">
            <CommentList target="work_item" targetId={detail.id} />
            <CommentForm target="work_item" targetId={detail.id} disabled={!canWrite} />
          </TabsContent>
          <TabsContent value="activities" className="pt-4">
            <ActivityTimeline target="work_item" targetId={detail.id} />
          </TabsContent>
        </WorkItemDetailTabs>
      </div>

      <WorkItemForm
        projectId={detail.projectId}
        teamId={detail.teamId}
        currentUserId={user.id}
        open={editOpen}
        onOpenChange={setEditOpen}
        item={detail}
        onCloseAutoFocus={restoreFocus}
      />

      <WorkItemSubmitDialog
        item={detail}
        open={submitState.open}
        defaultDraft={submitState.draft}
        onOpenChange={(open) => setSubmitState((prev) => ({ ...prev, open }))}
        onCloseAutoFocus={restoreFocus}
      />

      <Dialog open={rejectOpen} onOpenChange={(next) => !transitionMutation.isPending && setRejectOpen(next)}>
        <DialogContent onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>打回修改</DialogTitle>
            <DialogDescription>事项将退回「进行中」，最新一轮验证标记为已打回。</DialogDescription>
          </DialogHeader>
          <FormField label="打回原因（建议填写）" htmlFor={rejectNoteId}>
            <Textarea
              id={rejectNoteId}
              rows={4}
              placeholder="说明哪里需要调整或补充验证…"
              value={rejectNote}
              disabled={transitionMutation.isPending}
              onChange={(event) => setRejectNote(event.target.value)}
            />
          </FormField>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={transitionMutation.isPending}
              onClick={() => setRejectOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={transitionMutation.isPending}
              onClick={() => transitionMutation.mutate({ kind: 'reject', note: rejectNote })}
            >
              {transitionMutation.isPending ? '提交中…' : '确认打回'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={(next) => !transitionMutation.isPending && setCancelOpen(next)}>
        <DialogContent onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>取消事项 #{detail.number}</DialogTitle>
            <DialogDescription>取消后不再计入待处理事项，后续可随时恢复。</DialogDescription>
          </DialogHeader>
          <FormField label="取消原因（可选）" htmlFor={cancelReasonId}>
            <Textarea
              id={cancelReasonId}
              rows={3}
              placeholder="例如：需求变更、重复记录或不再处理…"
              value={cancelReason}
              disabled={transitionMutation.isPending}
              onChange={(event) => setCancelReason(event.target.value)}
            />
          </FormField>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={transitionMutation.isPending}
              onClick={() => setCancelOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={transitionMutation.isPending}
              onClick={() => transitionMutation.mutate({ kind: 'cancel', reason: cancelReason })}
            >
              {transitionMutation.isPending ? '处理中…' : '确认取消'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </WorkItemDetailSheet>
  )
}
