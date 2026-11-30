import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router'
import { botDomainLabel } from '@/features/bots/model/domains'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { formatDateTime } from '@/shared/lib/format'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import { CompactListSkeleton } from '@/shared/ui/page-skeleton'
import { EmptyState, PageError } from '@/shared/ui/page-state'
import { useToast } from '@/shared/ui/toast'
import { approvalsQueryKey, botApprovalsOptions, chatsQueryKey, syncBotChatRowsDelta } from '../api/queries'

/**
 * 团队待审批写工具收件箱，支持直接处理审批或跳转到原会话查看完整上下文。
 * @param props 团队标识与只读标记。
 * @returns 待审批列表、空态与错误重试视图。
 */
export function ChatApprovalsView({ teamId, readOnly }: { teamId: string; readOnly: boolean }) {
  const client = useQueryClient()
  const { showToast } = useToast()
  const query = useQuery(botApprovalsOptions(teamId, { status: 'pending' }))
  const items = query.data?.data.items ?? []

  const decide = useMutation({
    mutationFn: ({
      approvalId,
      decision,
    }: {
      approvalId: string
      chatId: string
      decision: 'approve' | 'always_allow' | 'reject'
    }) => apiClient.decideBotApproval(approvalId, { decision }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async (_res, { chatId, decision }) => {
      showToast(
        decision === 'reject'
          ? '已拒绝该操作'
          : decision === 'always_allow'
            ? '已允许并记住自动放行规则'
            : '已允许本次操作',
        'success',
      )
      await Promise.all([
        client.invalidateQueries({ queryKey: [...approvalsQueryKey, teamId] }),
        client.invalidateQueries({ queryKey: [...chatsQueryKey, teamId] }),
        syncBotChatRowsDelta(client, chatId),
      ])
    },
  })

  return (
    <div className="dsh-panel-scroll chat-approvals-view">
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">待审批写操作</h2>
            <p className="small muted">智能体发起平台写操作前需要确认；等待审批期间会话不会被阻塞。</p>
          </div>
          <Badge variant="outline">{items.length} 条待处理</Badge>
        </div>

        {query.isPending && <CompactListSkeleton rows={4} bordered label="待审批列表加载中" />}
        {query.isError && (
          <PageError
            title="待审批列表加载失败"
            error={query.error}
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        )}
        {query.isSuccess && items.length === 0 && (
          <EmptyState
            icon={<ShieldCheck />}
            title="当前没有待处理的审批"
            description="当智能体请求执行创建需求、更新 Bug 或触发流水线等写操作时，会在这里和对应会话中出现。"
          />
        )}
        {decide.isError && (
          <p role="alert" className="field-error">
            {describeRequestError(decide.error).description}
          </p>
        )}
        {items.length > 0 && (
          <ul className="space-y-3" aria-label="待审批写操作列表">
            {items.map((item) => {
              const busy = decide.isPending && decide.variables?.approvalId === item.id
              return (
                <li key={item.id} className="chat-approval-card" data-status="pending">
                  <div className="chat-approval-head">
                    <ShieldAlert className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    <Badge variant="outline">{botDomainLabel(item.toolDomain)}</Badge>
                    <strong className="min-w-0 flex-1 wrap-break-word">{item.summary}</strong>
                    <Button asChild size="xs" variant="ghost">
                      <Link to={`/collaboration/${item.chatId}`}>
                        进入会话
                        <ArrowUpRight className="size-3.5" aria-hidden="true" />
                      </Link>
                    </Button>
                  </div>
                  <p className="small muted">
                    {item.botName} · 工具 <code className="font-mono">{item.toolName}</code> · 有效期至{' '}
                    {formatDateTime(item.expiresAt)}
                  </p>
                  {item.args !== undefined && item.args !== null && (
                    <details className="chat-approval-args">
                      <summary className="small quiet cursor-pointer">查看参数</summary>
                      <pre className="chat-pre-box">{JSON.stringify(item.args, null, 2)}</pre>
                    </details>
                  )}
                  {!readOnly && (
                    <div className="chat-approval-buttons pt-1">
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => decide.mutate({ approvalId: item.id, chatId: item.chatId, decision: 'approve' })}
                      >
                        允许本次
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          decide.mutate({ approvalId: item.id, chatId: item.chatId, decision: 'always_allow' })
                        }
                      >
                        始终允许
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => decide.mutate({ approvalId: item.id, chatId: item.chatId, decision: 'reject' })}
                      >
                        拒绝
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
