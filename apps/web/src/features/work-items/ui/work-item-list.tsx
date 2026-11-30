import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Bug, CheckSquare, FileText, GitCommitHorizontal, ImageIcon, Plus, Search, Wrench } from 'lucide-react'
import { useSession } from '@/features/identity/model/session'
import { projectQueryOptions } from '@/features/projects/api/queries'
import { isNestedInteractiveTarget } from '@/shared/lib/clickable'
import { formatDateTime } from '@/shared/lib/format'
import { parseListState, toSearchParams, updateListState } from '@/shared/lib/list-state'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import { Input } from '@/shared/ui/controls/input'
import { Select } from '@/shared/ui/controls/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/controls/table'
import { TableSkeleton } from '@/shared/ui/page-skeleton'
import { EmptyState, PageError } from '@/shared/ui/page-state'
import { StatusBadge } from '@/shared/ui/status-badge'
import { UserAvatar } from '@/shared/ui/user-avatar'
import { canWriteWorkItems } from '../api/mutations'
import { workItemListQueryOptions } from '../api/queries'
import { WORK_ITEM_STATUS_LABELS, WORK_ITEM_TYPE_LABELS, workItemStatusTone } from '../model/labels'
import type { WorkItemStatus, WorkItemType } from '../model/types'
import { WorkItemDetailPane } from './work-item-detail'
import { WorkItemForm } from './work-item-form'

const ALLOWED_TYPES: readonly WorkItemType[] = ['feature', 'bug', 'chore']
const ALLOWED_STATUSES: readonly WorkItemStatus[] = ['todo', 'in_progress', 'in_review', 'done', 'cancelled']

function parseItemType(raw: string | null): WorkItemType | '' {
  if (raw === 'feature' || raw === 'bug' || raw === 'chore') return raw
  return ''
}

function parseItemStatus(raw: string): WorkItemStatus | undefined {
  if (raw === 'todo' || raw === 'in_progress' || raw === 'in_review' || raw === 'done' || raw === 'cancelled') {
    return raw
  }
  return undefined
}

function WorkItemTypeIcon({ type }: { type: WorkItemType }) {
  if (type === 'bug') return <Bug className="size-4 shrink-0 text-destructive" aria-hidden="true" />
  if (type === 'chore') return <Wrench className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  return <FileText className="size-4 shrink-0 text-primary" aria-hidden="true" />
}

/**
 * 项目统一事项列表与右侧详情；支持按类型分段、状态筛选（高亮待验收计数）、#编号/标题搜索，并同步写入 URL。
 * @param props 所属项目 ID。
 * @returns 事项工作区主界面，覆盖加载、错误、空态、无匹配、只读与分页状态。
 */
export function WorkItemList({ projectId }: { projectId: string }) {
  const { role, user } = useSession()
  const project = useQuery(projectQueryOptions(projectId))
  const [params, setParams] = useSearchParams()
  const baseState = parseListState(params, { statuses: ALLOWED_STATUSES })
  const itemType = parseItemType(params.get('type'))
  const [searchInput, setSearchInput] = useState(baseState.search)
  const [createOpen, setCreateOpen] = useState(false)

  useEffect(() => {
    setSearchInput(baseState.search)
  }, [baseState.search])

  const commitParams = (patch: Partial<typeof baseState> & { type?: WorkItemType | '' }) => {
    const nextType = patch.type !== undefined ? patch.type : itemType
    const typeChanged = patch.type !== undefined && patch.type !== itemType
    const nextBase = updateListState(baseState, {
      ...patch,
      ...(typeChanged && patch.page === undefined ? { page: 1 } : {}),
    })
    const nextParams = toSearchParams(nextBase)
    if (nextType) nextParams.set('type', nextType)
    setParams(nextParams)
  }

  useEffect(() => {
    if (searchInput.trim() === baseState.search) return
    const timer = window.setTimeout(() => {
      const nextBase = updateListState(parseListState(params, { statuses: ALLOWED_STATUSES }), {
        search: searchInput.trim(),
      })
      const nextParams = toSearchParams(nextBase)
      const currentType = parseItemType(params.get('type'))
      if (currentType) nextParams.set('type', currentType)
      setParams(nextParams)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [searchInput, baseState.search, params, setParams])

  const statusFilter = parseItemStatus(baseState.status)
  const query = useQuery(
    workItemListQueryOptions(projectId, {
      ...(itemType ? { type: itemType } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(baseState.search ? { search: baseState.search } : {}),
      page: baseState.page,
      pageSize: baseState.pageSize,
    }),
  )

  const canWrite = canWriteWorkItems(role)

  if (query.isPending) {
    return <TableSkeleton toolbar rows={7} columns={['48%', '18%', '16%', '18%']} label="事项列表加载中" />
  }

  if (query.isError && !query.data) {
    return (
      <PageError
        title="事项列表加载失败"
        error={query.error}
        retrying={query.isFetching}
        retryLabel="重新加载"
        onRetry={() => void query.refetch()}
      />
    )
  }

  const { items, counts, total, pageSize } = query.data.data
  const isEmpty = items.length === 0
  const filtered = Boolean(itemType || baseState.status || baseState.search)

  return (
    <div className="row items-workspace">
      <div className="items-workspace-main">
        <div className="list-toolbar">
          <div className="filters">
            <div className="segments" role="group" aria-label="事项类型筛选">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={itemType === ''}
                className={`segment rounded-none${itemType === '' ? ' active' : ''}`}
                onClick={() => commitParams({ type: '' })}
              >
                全部 {counts.all > 0 ? `(${counts.all})` : ''}
              </Button>
              {ALLOWED_TYPES.map((typeKey) => {
                const count = counts[typeKey]
                return (
                  <Button
                    key={typeKey}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={itemType === typeKey}
                    className={`segment rounded-none${itemType === typeKey ? ' active' : ''}`}
                    onClick={() => commitParams({ type: typeKey })}
                  >
                    {WORK_ITEM_TYPE_LABELS[typeKey]} {count > 0 ? `(${count})` : ''}
                  </Button>
                )
              })}
            </div>

            <Select
              className="filter-select"
              aria-label="事项状态"
              value={baseState.status}
              onChange={(event) => commitParams({ status: event.target.value })}
            >
              <option value="">全部状态</option>
              {ALLOWED_STATUSES.map((statusKey) => (
                <option key={statusKey} value={statusKey}>
                  {WORK_ITEM_STATUS_LABELS[statusKey]}
                </option>
              ))}
            </Select>

            {counts.inReview > 0 && (
              <Button
                type="button"
                variant={baseState.status === 'in_review' ? 'secondary' : 'outline'}
                size="sm"
                aria-pressed={baseState.status === 'in_review'}
                onClick={() => commitParams({ status: baseState.status === 'in_review' ? '' : 'in_review' })}
              >
                待验收
                <Badge variant="secondary">{counts.inReview}</Badge>
              </Button>
            )}

            <label className="search">
              <Search className="size-4" aria-hidden="true" />
              <Input
                className="search-input"
                aria-label="搜索事项"
                placeholder="搜索 #编号 或标题"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </label>
          </div>

          {canWrite && (
            <Button type="button" onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" aria-hidden="true" />
              新建事项
            </Button>
          )}
        </div>

        {isEmpty ? (
          <EmptyState
            mascot="prism"
            title={filtered ? '没有符合条件的事项' : '还没有事项'}
            description={
              filtered
                ? '当前类型、状态或关键词没有找到事项，可以清除筛选后查看全部。'
                : '创建第一条需求、Bug 或杂项任务，把修改提交、验证截图和验收记录集中在一个地方。'
            }
            action={
              filtered ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSearchInput('')
                    setParams(new URLSearchParams())
                  }}
                >
                  清除筛选
                </Button>
              ) : canWrite ? (
                <Button type="button" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" aria-hidden="true" />
                  新建事项
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table className="table">
            <TableHeader>
              <TableRow>
                <TableHead>事项</TableHead>
                <TableHead>负责人</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>更新时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const { evidence } = item
                return (
                  <TableRow
                    key={item.id}
                    className={`clickable-row${baseState.openId === item.id ? ' selected' : ''}`}
                    onClick={(event) => {
                      if (isNestedInteractiveTarget(event.target)) return
                      event.currentTarget
                        .querySelector<HTMLButtonElement>('.item-title')
                        ?.focus({ preventScroll: true })
                      commitParams({ openId: item.id })
                    }}
                  >
                    <TableCell>
                      <div className="item-cell">
                        <WorkItemTypeIcon type={item.type} />
                        <Button
                          type="button"
                          variant="ghost"
                          className="item-title"
                          onClick={(event) => {
                            event.currentTarget.focus({ preventScroll: true })
                            commitParams({ openId: item.id })
                          }}
                        >
                          <span className="item-id">#{item.number}</span>
                          <span className="item-title-text">{item.title}</span>
                        </Button>
                        <div className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
                          {evidence.screenshotCount > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5"
                              title={`含 ${evidence.screenshotCount} 张验证截图`}
                            >
                              <ImageIcon className="size-3" aria-hidden="true" />
                              {evidence.screenshotCount}
                            </span>
                          )}
                          {evidence.codeReferenceCount > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5"
                              title={`关联 ${evidence.codeReferenceCount} 条代码引用`}
                            >
                              <GitCommitHorizontal className="size-3" aria-hidden="true" />
                              {evidence.codeReferenceCount}
                            </span>
                          )}
                          {evidence.checklistTotal > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5"
                              title={`待办 ${evidence.checklistDone}/${evidence.checklistTotal}`}
                            >
                              <CheckSquare className="size-3" aria-hidden="true" />
                              {evidence.checklistDone}/{evidence.checklistTotal}
                            </span>
                          )}
                        </div>
                        <span className="mobile-status">
                          <StatusBadge tone={workItemStatusTone(item.status)}>
                            {WORK_ITEM_STATUS_LABELS[item.status]}
                          </StatusBadge>
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {item.assignee ? (
                        <span className="inline-flex items-center gap-1.5">
                          <UserAvatar
                            name={item.assignee.name}
                            image={item.assignee.image}
                            toneSeed={item.assignee.userId}
                            className="size-5"
                          />
                          <span>{item.assignee.name}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">未指定</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={workItemStatusTone(item.status)}>
                        {WORK_ITEM_STATUS_LABELS[item.status]}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="quiet">{formatDateTime(item.updatedAt)}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}

        {!isEmpty && total > pageSize && (
          <div className="pagination">
            <span className="quiet">共 {total} 条</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={baseState.page <= 1}
              onClick={() => commitParams({ page: baseState.page - 1 })}
            >
              上一页
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={baseState.page * pageSize >= total}
              onClick={() => commitParams({ page: baseState.page + 1 })}
            >
              下一页
            </Button>
          </div>
        )}
      </div>

      {baseState.openId && (
        <WorkItemDetailPane
          key={baseState.openId}
          workItemId={baseState.openId}
          onClose={() => commitParams({ openId: null })}
        />
      )}

      {project.data?.data && (
        <WorkItemForm
          projectId={projectId}
          teamId={project.data.data.teamId}
          currentUserId={user.id}
          defaultType={itemType || 'feature'}
          open={createOpen}
          onOpenChange={setCreateOpen}
          onSaved={(id) => commitParams({ openId: id })}
        />
      )}
    </div>
  )
}
