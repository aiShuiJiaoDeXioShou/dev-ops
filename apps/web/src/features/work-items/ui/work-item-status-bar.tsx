import { Check, CheckCircle2, Play, RotateCcw, Send, XCircle } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/controls/button'
import { WORK_ITEM_MAIN_FLOW, WORK_ITEM_STATUS_LABELS } from '../model/labels'
import type { WorkItemDetail } from '../model/types'

interface WorkItemStatusBarProps {
  /** 当前事项详情。 */
  item: WorkItemDetail
  /** 当前用户是否有写权限。 */
  canWrite: boolean
  /** 正在执行流转动作时禁用重复提交。 */
  isPending: boolean
  /** 动作执行失败时的错误提示。 */
  error?: string
  /** 开始处理（todo -> in_progress）。 */
  onStart: () => void
  /** 打开提交验证弹窗（支持流转到待验收或补充记录）。 */
  onOpenSubmit: (draft?: boolean) => void
  /** 一键验收通过（in_review -> done）。 */
  onApprove: () => void
  /** 打开打回修改弹窗（in_review -> in_progress）。 */
  onOpenReject: () => void
  /** 重新打开（done -> in_progress）。 */
  onReopen: () => void
  /** 恢复已取消事项（cancelled -> todo）。 */
  onRestore: () => void
}

/**
 * 渲染统一事项 4 步简洁进度条及主操作区；待验收时突出一键「验收通过」与「打回修改」。
 * @param props 事项状态、权限、执行状态与各流转回调。
 * @returns 状态流转条与上下文操作按钮组。
 */
export function WorkItemStatusBar({
  item,
  canWrite,
  isPending,
  error,
  onStart,
  onOpenSubmit,
  onApprove,
  onOpenReject,
  onReopen,
  onRestore,
}: WorkItemStatusBarProps) {
  const isCancelled = item.status === 'cancelled'
  const currentIndex = WORK_ITEM_MAIN_FLOW.indexOf(item.status)

  return (
    <section aria-label="事项进度与流转" className="space-y-3 rounded-xl border border-border bg-secondary/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {isCancelled ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <XCircle className="size-4 text-destructive" aria-hidden="true" />
            <span>该事项已取消，可随时恢复到待办状态。</span>
          </div>
        ) : (
          <ol className="flex flex-wrap items-center gap-2" aria-label="状态进度">
            {WORK_ITEM_MAIN_FLOW.map((step, index) => {
              const isCompleted = currentIndex > index
              const isCurrent = currentIndex === index
              return (
                <li key={step} className="flex items-center gap-2">
                  <span
                    aria-current={isCurrent ? 'step' : undefined}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                      isCurrent && 'bg-primary text-primary-foreground',
                      isCompleted && 'bg-muted text-foreground',
                      !isCurrent && !isCompleted && 'text-muted-foreground',
                    )}
                  >
                    {isCompleted ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : (
                      <span aria-hidden="true">{index + 1}</span>
                    )}
                    {WORK_ITEM_STATUS_LABELS[step]}
                  </span>
                  {index < WORK_ITEM_MAIN_FLOW.length - 1 && (
                    <span className="text-xs text-muted-foreground" aria-hidden="true">
                      →
                    </span>
                  )}
                </li>
              )
            })}
          </ol>
        )}

        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            {item.status === 'todo' && (
              <Button type="button" size="sm" disabled={isPending} onClick={onStart}>
                <Play className="size-4" aria-hidden="true" />
                {isPending ? '处理中…' : '开始处理'}
              </Button>
            )}
            {item.status === 'in_progress' && (
              <Button type="button" size="sm" disabled={isPending} onClick={() => onOpenSubmit(false)}>
                <Send className="size-4" aria-hidden="true" />
                提交验收
              </Button>
            )}
            {item.status === 'in_review' && (
              <>
                <Button type="button" size="sm" disabled={isPending} onClick={onApprove}>
                  <CheckCircle2 className="size-4" aria-hidden="true" />
                  {isPending ? '提交中…' : '验收通过'}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={onOpenReject}>
                  <XCircle className="size-4" aria-hidden="true" />
                  打回修改
                </Button>
              </>
            )}
            {item.status === 'done' && (
              <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={onReopen}>
                <RotateCcw className="size-4" aria-hidden="true" />
                {isPending ? '处理中…' : '重新打开'}
              </Button>
            )}
            {item.status === 'cancelled' && (
              <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={onRestore}>
                <RotateCcw className="size-4" aria-hidden="true" />
                {isPending ? '恢复中…' : '恢复事项'}
              </Button>
            )}
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
