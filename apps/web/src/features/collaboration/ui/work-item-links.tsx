import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createIdempotencyKey, RequestError } from '@dev-ops/api-client'
import { ChevronRight, Link2, Unlink2 } from 'lucide-react'
import { Link } from 'react-router'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/shared/ui/controls/alert-dialog'
import { Badge } from '@/shared/ui/controls/badge'
import { Button, buttonVariants } from '@/shared/ui/controls/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFormBody,
  DialogFormFooter,
  DialogFormHeader,
  DialogTitle,
  DialogTrigger,
} from '@/shared/ui/controls/dialog'
import { FormField } from '@/shared/ui/controls/form-field'
import { Input } from '@/shared/ui/controls/input'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'
import { useToast } from '@/shared/ui/toast'

interface LinkedItemSummary {
  id: string
  number: number
  type: 'feature' | 'bug' | 'chore'
  title: string
  status: string
}

interface CandidatePage {
  items: LinkedItemSummary[]
  total: number
  pageSize: number
}

const PAGE_SIZE = 20
const SEARCH_DELAY_MS = 250
// 弹窗的全局按钮最小宽度用于底部主操作。候选项和分页按钮按内容定宽。
const COMPACT_DIALOG_BUTTON = 'min-w-0! px-3!'

const TYPE_LABELS: Record<LinkedItemSummary['type'], string> = {
  feature: '需求',
  bug: 'Bug',
  chore: '杂项',
}

const STATUS_LABELS: Record<string, string> = {
  todo: '待办',
  in_progress: '进行中',
  in_review: '待验收',
  done: '已完成',
  cancelled: '已取消',
}

function statusTone(status: string): StatusTone {
  switch (status) {
    case 'in_progress':
      return 'info'
    case 'in_review':
      return 'warning'
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

function LinkedWorkItemLabel({ item }: { item: LinkedItemSummary }) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="shrink-0 text-xs font-medium text-muted-foreground">#{item.number}</span>
      <Badge variant={item.type === 'bug' ? 'destructive' : 'secondary'}>{TYPE_LABELS[item.type]}</Badge>
      <span className="min-w-0 flex-1 text-sm wrap-anywhere">{item.title}</span>
      <StatusBadge tone={statusTone(item.status)}>{STATUS_LABELS[item.status] ?? item.status}</StatusBadge>
    </div>
  )
}

function LinkWorkItemDialog({
  projectId,
  sourceId,
  version,
  items,
  trigger,
  onClose,
}: {
  projectId: string
  sourceId: string
  version: number
  items: readonly LinkedItemSummary[]
  trigger: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const inputId = useId()
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [input, setInput] = useState('')
  const [filters, setFilters] = useState({ search: '', page: 1 })
  // 支持直接输入 #编号，其余文本交给服务端按标题/编号检索。
  const term = input.trim().replace(/^#\s*(?=\d+$)/, '')

  useEffect(() => {
    if (term === filters.search) return
    const timer = window.setTimeout(() => setFilters({ search: term, page: 1 }), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [term, filters.search])

  const candidateKey = ['collaboration', 'link-candidates', projectId]
  const candidates = useQuery<CandidatePage>({
    queryKey: [...candidateKey, filters],
    queryFn: async ({ signal }) => {
      const response = await apiClient.listWorkItems(
        projectId,
        {
          ...(filters.search ? { search: filters.search } : {}),
          page: filters.page,
          pageSize: PAGE_SIZE,
        },
        { signal },
      )
      return {
        items: response.data.items.filter((item) => item.id !== sourceId),
        total: response.data.total,
        pageSize: response.data.pageSize,
      }
    },
  })

  const link = useMutation({
    mutationFn: (targetItemId: string) =>
      apiClient.linkWorkItem(sourceId, { version, targetItemId }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async (response, targetId) => {
      queryClient.setQueryData(['work-items', 'detail', sourceId], response)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['work-items', 'detail', targetId] }),
        queryClient.invalidateQueries({ queryKey: ['work-items', 'list', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['collaboration', 'activities', 'work_item', sourceId] }),
      ])
      showToast('已关联事项。', 'success')
      onClose()
    },
    onError: async (cause) => {
      if (
        cause instanceof RequestError &&
        (cause.serverCode === 'VERSION_CONFLICT' || cause.serverCode === 'DUPLICATE_RELATION')
      ) {
        await queryClient.invalidateQueries({ queryKey: ['work-items', 'detail', sourceId] })
      }
    },
  })

  const linkedIds = new Set(items.map((item) => item.id))
  const isSearching = filters.search !== term || candidates.isFetching || candidates.isPending
  const page = candidates.data
  const totalPages = page ? Math.ceil(page.total / page.pageSize) : 0
  const changePage = (nextPage: number) => {
    link.reset()
    setFilters({ ...filters, page: nextPage })
  }

  let results: ReactNode
  if (isSearching) {
    results = (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        正在查找事项…
      </p>
    )
  } else if (candidates.isError) {
    results = (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">
          {describeRequestError(candidates.error).description}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void candidates.refetch()}>
          重试
        </Button>
      </div>
    )
  } else if (!page?.items.length) {
    results = (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        {term ? '没有找到匹配的事项。' : '当前项目没有其他可关联事项。'}
      </p>
    )
  } else {
    results = (
      <ul className="divide-y divide-border rounded-lg border border-border" aria-label="可关联的事项">
        {page.items.map((item) => (
          <li key={item.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
            <LinkedWorkItemLabel item={item} />
            {linkedIds.has(item.id) ? (
              <span className="shrink-0 text-xs text-muted-foreground">已关联</span>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={COMPACT_DIALOG_BUTTON}
                aria-label={`关联 #${item.number} ${item.title}`}
                disabled={link.isPending}
                onClick={() => link.mutate(item.id)}
              >
                关联
              </Button>
            )}
          </li>
        ))}
      </ul>
    )
  }

  return (
    <DialogContent
      layout="form"
      className="gap-0! p-0!"
      showCloseButton={false}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        trigger.current?.focus({ preventScroll: true })
      }}
      onEscapeKeyDown={(event) => {
        if (link.isPending) event.preventDefault()
      }}
      onPointerDownOutside={(event) => {
        if (link.isPending) event.preventDefault()
      }}
    >
      <DialogFormHeader>
        <DialogTitle>关联已有事项</DialogTitle>
        <DialogDescription>在当前项目中选择要双向关联的事项。</DialogDescription>
      </DialogFormHeader>
      <div className="shrink-0 px-4 pt-4 sm:px-6">
        <FormField label="搜索事项" htmlFor={inputId}>
          <Input
            id={inputId}
            type="search"
            placeholder="输入 #编号 或标题"
            maxLength={200}
            value={input}
            disabled={link.isPending}
            onChange={(event) => {
              link.reset()
              setInput(event.target.value)
            }}
          />
        </FormField>
      </div>
      <DialogFormBody className="space-y-3">
        {link.error && (
          <p role="alert" className="text-sm text-destructive">
            {describeRequestError(link.error).description}
          </p>
        )}
        {link.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            正在关联…
          </p>
        )}
        {results}
      </DialogFormBody>
      <DialogFormFooter>
        {totalPages > 1 && (
          <div className="mr-auto flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={COMPACT_DIALOG_BUTTON}
              disabled={isSearching || link.isPending || filters.page <= 1}
              onClick={() => changePage(filters.page - 1)}
            >
              上一页
            </Button>
            <span className="text-xs text-muted-foreground">
              {filters.page} / {totalPages} 页
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={COMPACT_DIALOG_BUTTON}
              disabled={isSearching || link.isPending || filters.page >= totalPages}
              onClick={() => changePage(filters.page + 1)}
            >
              下一页
            </Button>
          </div>
        )}
        <DialogClose asChild>
          <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={link.isPending}>
            取消
          </Button>
        </DialogClose>
      </DialogFormFooter>
    </DialogContent>
  )
}

/**
 * 展示当前事项的双向关联列表，有写权限的成员可添加或移除关联。
 * @param props 当前事项标识、版本号、所属项目、关联摘要列表与写权限。
 * @returns 指向对端事项详情的链接列表、搜索弹窗与移除确认弹窗。
 */
export function WorkItemLinks({
  projectId,
  workItemId,
  version,
  items,
  canWrite,
}: {
  projectId: string
  workItemId: string
  version: number
  items: readonly LinkedItemSummary[]
  canWrite: boolean
}) {
  const [open, setOpen] = useState(false)
  const [removal, setRemoval] = useState<{ item: LinkedItemSummary; trigger: HTMLButtonElement } | null>(null)
  const client = useQueryClient()
  const { showToast } = useToast()
  const trigger = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const basePath = `/projects/${projectId}/items`

  const unlinkMutation = useMutation({
    mutationFn: (targetItemId: string) =>
      apiClient.unlinkWorkItem(workItemId, targetItemId, { version }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async (result, targetItemId) => {
      client.setQueryData(['work-items', 'detail', workItemId], result)
      await Promise.all([
        client.invalidateQueries({ queryKey: ['work-items', 'detail', targetItemId] }),
        client.invalidateQueries({ queryKey: ['work-items', 'list', projectId] }),
        client.invalidateQueries({ queryKey: ['collaboration', 'activities', 'work_item', workItemId] }),
      ])
      setRemoval(null)
      showToast('关联已移除。', 'success')
    },
    onError: (cause: unknown) => {
      showToast(describeRequestError(cause).description, 'error')
    },
  })

  return (
    <section className="space-y-2" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="text-sm font-semibold">
          关联事项
        </h3>
        {canWrite && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button ref={trigger} type="button" variant="outline" size="sm" className="pointer-coarse:min-h-11">
                <Link2 className="size-4" aria-hidden="true" />
                关联事项
              </Button>
            </DialogTrigger>
            {open && (
              <LinkWorkItemDialog
                projectId={projectId}
                sourceId={workItemId}
                version={version}
                items={items}
                trigger={trigger}
                onClose={() => setOpen(false)}
              />
            )}
          </Dialog>
        )}
      </div>
      {items.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border" aria-label="关联事项列表">
          {items.map((item) => (
            <li key={item.id} className="flex min-w-0 items-center">
              <Link
                to={`${basePath}?openId=${encodeURIComponent(item.id)}`}
                aria-label={`#${item.number} ${item.title} ${STATUS_LABELS[item.status] ?? item.status}`}
                className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <LinkedWorkItemLabel item={item} />
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
              {canWrite && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="work-item-icon-button mr-1"
                  aria-label={`移除关联 #${item.number}`}
                  onClick={(event) => setRemoval({ item, trigger: event.currentTarget })}
                >
                  <Unlink2 aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">暂无关联事项。</p>
      )}
      {removal && (
        <AlertDialog
          open
          onOpenChange={(next) => {
            if (!next && !unlinkMutation.isPending) {
              const focusBack = removal.trigger.isConnected ? removal.trigger : trigger.current
              setRemoval(null)
              requestAnimationFrame(() => focusBack?.focus({ preventScroll: true }))
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                移除关联「#{removal.item.number} {removal.item.title}」？
              </AlertDialogTitle>
              <AlertDialogDescription>两边的关联列表会同时更新。</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={unlinkMutation.isPending}>取消</AlertDialogCancel>
              <AlertDialogAction
                className={buttonVariants({ variant: 'destructive' })}
                disabled={unlinkMutation.isPending}
                onClick={(event) => {
                  event.preventDefault()
                  unlinkMutation.mutate(removal.item.id)
                }}
              >
                {unlinkMutation.isPending ? '移除中…' : '确认移除'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  )
}
