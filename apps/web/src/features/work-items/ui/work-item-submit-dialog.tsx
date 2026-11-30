import { useEffect, useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { describeAttachmentError } from '@/features/attachments/lib/errors'
import { doneAttachmentIds, hasUnfinishedAttachments } from '@/features/attachments/lib/pending'
import type { PendingAttachment } from '@/features/attachments/model/types'
import { AttachmentField } from '@/features/attachments/ui/attachment-field'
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
import { Select } from '@/shared/ui/controls/select'
import { Switch } from '@/shared/ui/controls/switch'
import { Textarea } from '@/shared/ui/controls/textarea'
import { useToast } from '@/shared/ui/toast'
import { workItemMutations } from '../api/mutations'
import type { VerificationCheckStatus, WorkItemDetail } from '../model/types'

interface CheckDraft {
  id: string
  name: string
  status: VerificationCheckStatus
  note: string
}

/**
 * 人工在 Web 端提交或补充验证证据弹窗；附件默认标记为 stage=verification 并在详情首屏展示。
 * @param props 事项详情、弹窗开关、默认草稿模式与焦点归还回调。
 * @returns 验证提交表单弹窗；失败时保留用户输入与已上传附件。
 */
export function WorkItemSubmitDialog({
  item,
  open,
  defaultDraft = false,
  onOpenChange,
  onCloseAutoFocus,
}: {
  item: WorkItemDetail
  open: boolean
  defaultDraft?: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [summary, setSummary] = useState('')
  const [checks, setChecks] = useState<CheckDraft[]>([])
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const [draft, setDraft] = useState(defaultDraft)
  const [error, setError] = useState('')
  const [attachmentError, setAttachmentError] = useState('')
  const summaryId = useId()
  const draftId = useId()

  useEffect(() => {
    if (!open) return
    setSummary('')
    setChecks([])
    setAttachments([])
    setDraft(defaultDraft)
    setError('')
    setAttachmentError('')
  }, [open, defaultDraft])

  const mutation = useMutation({
    mutationFn: () => {
      const normalizedChecks = checks
        .map((row) => ({
          name: row.name.trim(),
          status: row.status,
          ...(row.note.trim() ? { note: row.note.trim() } : {}),
        }))
        .filter((row) => row.name.length > 0)

      return workItemMutations.submitVerification(item.id, {
        version: item.version,
        summary: summary.trim(),
        ...(normalizedChecks.length > 0 ? { checks: normalizedChecks } : {}),
        attachmentIds: doneAttachmentIds(attachments),
        draft,
      })
    },
    onSuccess: async (response) => {
      queryClient.setQueryData(['work-items', 'detail', item.id], {
        ...response,
        data: response.data.item,
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['work-items', 'list', item.projectId] }),
        queryClient.invalidateQueries({ queryKey: ['collaboration', 'activities', 'work_item', item.id] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
      ])
      showToast(draft ? '验证草稿已保存。' : '已提交验证，事项进入待验收。', 'success')
      onOpenChange(false)
    },
    onError: (cause: unknown) => {
      const text = describeRequestError(cause).description || describeAttachmentError(cause)
      setError(text)
    },
  })

  const addCheckRow = () => {
    setChecks((prev) => [
      ...prev,
      { id: `chk-${globalThis.crypto.randomUUID()}`, name: '', status: 'passed', note: '' },
    ])
  }

  const updateCheckRow = (id: string, patch: Partial<CheckDraft>) => {
    setChecks((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  const removeCheckRow = (id: string) => {
    setChecks((prev) => prev.filter((row) => row.id !== id))
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setAttachmentError('')
    if (!summary.trim()) {
      setError('请填写改动与验证摘要。')
      return
    }
    if (hasUnfinishedAttachments(attachments)) {
      setAttachmentError('还有验证附件正在上传或上传失败，请等待完成或移除后再提交。')
      return
    }
    mutation.mutate()
  }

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
          <DialogTitle>{draft ? '补充验证记录' : '提交验收'}</DialogTitle>
          <DialogDescription>上传本次改动的截图与检查结论，验收人将在详情首屏直接核对。</DialogDescription>
        </DialogFormHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogFormBody className="space-y-5">
            <FormField label="改动与验证说明" htmlFor={summaryId} required>
              <Textarea
                id={summaryId}
                rows={4}
                placeholder="简述本次完成了什么改动、做了哪些验证或遗留注意事项…"
                value={summary}
                disabled={mutation.isPending}
                onChange={(event) => setSummary(event.target.value)}
              />
            </FormField>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">检查项（可选）</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={mutation.isPending || checks.length >= 30}
                  onClick={addCheckRow}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  添加检查项
                </Button>
              </div>
              {checks.length > 0 && (
                <ul className="space-y-2">
                  {checks.map((row) => (
                    <li
                      key={row.id}
                      className="grid gap-2 rounded-lg border border-border bg-secondary/30 p-2.5 sm:grid-cols-12"
                    >
                      <div className="sm:col-span-5">
                        <Input
                          aria-label="检查项名称"
                          placeholder="如 pnpm check / 移动端核对"
                          value={row.name}
                          disabled={mutation.isPending}
                          onChange={(event) => updateCheckRow(row.id, { name: event.target.value })}
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <Select
                          aria-label="检查项状态"
                          value={row.status}
                          disabled={mutation.isPending}
                          onChange={(event) => {
                            const value = event.target.value
                            if (value === 'passed' || value === 'failed' || value === 'skipped') {
                              updateCheckRow(row.id, { status: value })
                            }
                          }}
                        >
                          <option value="passed">通过</option>
                          <option value="failed">失败</option>
                          <option value="skipped">未执行</option>
                        </Select>
                      </div>
                      <div className="flex items-center gap-1.5 sm:col-span-4">
                        <Input
                          aria-label="检查项备注"
                          placeholder="备注（可选）"
                          value={row.note}
                          disabled={mutation.isPending}
                          onChange={(event) => updateCheckRow(row.id, { note: event.target.value })}
                        />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label="删除检查项"
                          disabled={mutation.isPending}
                          onClick={() => removeCheckRow(row.id)}
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <AttachmentField
              projectId={item.projectId}
              stage="verification"
              label="验证截图与报告"
              value={attachments}
              onChange={setAttachments}
              error={attachmentError || null}
              disabled={mutation.isPending}
            />

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
              <label htmlFor={draftId} className="cursor-pointer space-y-0.5 text-sm">
                <span className="block font-medium">仅保存草稿</span>
                <span className="block text-xs text-muted-foreground">
                  记录本轮验证证据，但暂不把事项流转为「待验收」
                </span>
              </label>
              <Switch id={draftId} checked={draft} disabled={mutation.isPending} onCheckedChange={setDraft} />
            </div>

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
              {mutation.isPending ? '提交中…' : draft ? '保存草稿' : '提交验收'}
            </Button>
          </DialogFormFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
