import { useState } from 'react'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Info,
  LoaderCircle,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Square,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react'
import { formatFileSize, truncateFileName } from '@/features/attachments/lib/display'
import { botDomainLabel } from '@/features/bots/model/domains'
import { BotAvatar } from '@/features/bots/ui/bot-avatar'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { formatDateTime } from '@/shared/lib/format'
import { cn } from '@/shared/lib/utils'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import { Input } from '@/shared/ui/controls/input'
import { useToast } from '@/shared/ui/toast'
import {
  approvalsQueryKey,
  chatDetailQueryKey,
  chatsQueryKey,
  syncBotChatRowsDelta,
  type BotChatRow,
} from '../api/queries'
import { ConversationMarkdown } from './conversation-markdown'

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  return typeof value === 'string' ? value : ''
}

function readOptionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readAttachments(
  body: Record<string, unknown>,
): Array<{ id: string; fileName: string; sizeBytes: number; contentType: string | null }> {
  const raw = body.attachments
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || typeof record.fileName !== 'string') return []
    return [
      {
        id: record.id,
        fileName: record.fileName,
        sizeBytes: typeof record.sizeBytes === 'number' ? record.sizeBytes : 0,
        contentType: typeof record.contentType === 'string' ? record.contentType : null,
      },
    ]
  })
}

function formatArgsPreview(args: unknown): string {
  if (args === undefined || args === null) return ''
  try {
    return JSON.stringify(args, null, 2)
  } catch {
    return String(args)
  }
}

function UserMessageRow({ row, chatId, showSpeaker }: { row: BotChatRow; chatId: string; showSpeaker: boolean }) {
  const text = readString(row.body, 'text')
  const attachments = readAttachments(row.body)
  const templateName = readString(row.body, 'promptTemplateName')
  return (
    <article id={`row-${row.id}`} className="dsh-message dsh-user">
      {showSpeaker && row.speakerName && <span className="small quiet">{row.speakerName}</span>}
      {attachments.length > 0 && (
        <ul className="conversation-message-files" aria-label="消息附件">
          {attachments.map((file) => (
            <li key={file.id}>
              <a
                className="conversation-file-link"
                href={`/api/v1/bot-chats/${encodeURIComponent(chatId)}/rows/${encodeURIComponent(row.id)}/attachments/${encodeURIComponent(file.id)}/download`}
                download={file.fileName}
                aria-label={`下载 ${file.fileName}`}
                title={file.fileName}
              >
                <Download size={16} aria-hidden="true" />
                <span>{truncateFileName(file.fileName)}</span>
                <small>{formatFileSize(file.sizeBytes)}</small>
              </a>
            </li>
          ))}
        </ul>
      )}
      {text && <div className="dsh-user-bubble whitespace-pre-wrap wrap-break-word">{text}</div>}
      <div className="dsh-user-meta row flex-wrap gap-2">
        <time dateTime={row.createdAt}>{clock.format(new Date(row.createdAt))}</time>
        {templateName && <span className="small quiet">模板 /{templateName}</span>}
      </div>
    </article>
  )
}

function AssistantMessageRow({ row, showSpeaker }: { row: BotChatRow; showSpeaker: boolean }) {
  const { showToast } = useToast()
  const text = readString(row.body, 'text')
  const thinking = readString(row.body, 'thinking')
  const status = readString(row.body, 'status') || 'done'
  const errorMessage = readString(row.body, 'errorMessage')
  const isStreaming = status === 'streaming'

  async function copyReply() {
    try {
      await navigator.clipboard.writeText(text)
      showToast('已复制回复内容', 'success')
    } catch {
      showToast('复制失败，请检查剪贴板权限。', 'error')
    }
  }

  return (
    <article
      id={`row-${row.id}`}
      aria-label={row.speakerName ?? '智能体回复'}
      className={cn('dsh-message dsh-assistant', isStreaming && 'is-streaming', status === 'stopped' && 'is-stopped')}
    >
      {(showSpeaker || isStreaming || status === 'stopped' || status === 'failed') && (
        <div className="chat-row-header">
          {showSpeaker && row.speakerId && (
            <span className="chat-row-speaker">
              <BotAvatar botId={row.speakerId} avatarKey={row.speakerAvatar} />
              <strong>{row.speakerName ?? '智能体'}</strong>
            </span>
          )}
          {isStreaming && (
            <Badge variant="secondary" className="chat-status-badge">
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              正在生成
            </Badge>
          )}
          {status === 'stopped' && (
            <Badge variant="outline" className="chat-status-badge">
              已停止
            </Badge>
          )}
          {status === 'failed' && (
            <Badge variant="destructive" className="chat-status-badge">
              执行失败
            </Badge>
          )}
        </div>
      )}
      {thinking && (
        <details className="chat-thinking-box" open={isStreaming && !text}>
          <summary className="chat-thinking-summary">
            <Brain className="size-3.5 shrink-0" aria-hidden="true" />
            <span>思考过程</span>
            <ChevronDown className="chat-disclosure-chevron size-3.5" aria-hidden="true" />
          </summary>
          <div className="chat-thinking-body whitespace-pre-wrap wrap-break-word">{thinking}</div>
        </details>
      )}
      {text ? (
        <div className="conversation-answer">
          <ConversationMarkdown text={text} running={isStreaming} />
        </div>
      ) : isStreaming && !thinking ? (
        <p className="small muted">正在组织回复…</p>
      ) : null}
      {errorMessage && (
        <p role="alert" className="chat-inline-error">
          {errorMessage}
        </p>
      )}
      {!isStreaming && (
        <div className="chat-row-meta">
          <time className="dsh-time" dateTime={row.createdAt}>
            {clock.format(new Date(row.createdAt))}
          </time>
          {text && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="chat-row-copy"
              aria-label="复制回复内容"
              onClick={() => void copyReply()}
            >
              <Copy className="size-3.5" aria-hidden="true" />
              复制
            </Button>
          )}
        </div>
      )}
    </article>
  )
}

function ToolCallRow({ row }: { row: BotChatRow }) {
  const toolName = readString(row.body, 'toolName')
  const domain = readString(row.body, 'domain')
  const summary = readString(row.body, 'summary') || toolName
  const status = readString(row.body, 'status') || 'running'
  const outputPreview = readString(row.body, 'outputPreview')
  const durationMs = readOptionalNumber(row.body, 'durationMs')
  const argsText = formatArgsPreview(row.body.args)

  const statusLabel =
    status === 'running' ? '执行中' : status === 'succeeded' ? '已完成' : status === 'rejected' ? '已拒绝' : '失败'

  return (
    <article id={`row-${row.id}`} className="dsh-message dsh-assistant">
      <details className="chat-tool-card" data-status={status}>
        <summary className="chat-tool-summary">
          <span className="chat-tool-icon" aria-hidden="true">
            {status === 'running' ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : status === 'succeeded' ? (
              <CheckCircle2 className="size-4" />
            ) : (
              <XCircle className="size-4" />
            )}
          </span>
          <Wrench className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Badge variant="outline">{botDomainLabel(domain)}</Badge>
          <span className="chat-tool-title">{summary}</span>
          <span className="chat-tool-status">
            {statusLabel}
            {typeof durationMs === 'number' ? ` · ${durationMs}ms` : ''}
          </span>
          <ChevronDown className="chat-disclosure-chevron size-3.5 shrink-0" aria-hidden="true" />
        </summary>
        <div className="chat-tool-body">
          <p className="small muted">
            工具：<code className="font-mono">{toolName}</code>
          </p>
          {argsText && (
            <div className="chat-tool-block">
              <span className="small quiet">调用参数</span>
              <pre className="chat-pre-box">{argsText}</pre>
            </div>
          )}
          {outputPreview && (
            <div className="chat-tool-block">
              <span className="small quiet">返回摘要</span>
              <pre className="chat-pre-box">{outputPreview}</pre>
            </div>
          )}
        </div>
      </details>
    </article>
  )
}

function ApprovalCardRow({
  row,
  teamId,
  chatId,
  readOnly,
}: {
  row: BotChatRow
  teamId: string
  chatId: string
  readOnly: boolean
}) {
  const client = useQueryClient()
  const { showToast } = useToast()
  const [note, setNote] = useState('')
  const approvalId = readString(row.body, 'approvalId')
  const toolName = readString(row.body, 'toolName')
  const toolDomain = readString(row.body, 'toolDomain')
  const summary = readString(row.body, 'summary') || toolName
  const status = readString(row.body, 'status') || 'pending'
  const decidedByName = readString(row.body, 'decidedByName')
  const decisionNote = readString(row.body, 'decisionNote')
  const expiresAt = readString(row.body, 'expiresAt')
  const argsText = formatArgsPreview(row.body.args)
  const isPending = status === 'pending'

  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'always_allow' | 'reject') =>
      apiClient.decideBotApproval(
        approvalId,
        { decision, ...(note.trim() ? { note: note.trim() } : {}) },
        { idempotencyKey: createIdempotencyKey() },
      ),
    onSuccess: async (_result, decision) => {
      setNote('')
      showToast(
        decision === 'reject'
          ? '已拒绝该操作'
          : decision === 'always_allow'
            ? '已允许并记住自动放行规则'
            : '已允许本次操作，智能体将继续执行',
        'success',
      )
      await Promise.all([
        syncBotChatRowsDelta(client, chatId),
        client.invalidateQueries({ queryKey: [...chatDetailQueryKey, chatId] }),
        client.invalidateQueries({ queryKey: [...chatsQueryKey, teamId] }),
        client.invalidateQueries({ queryKey: [...approvalsQueryKey, teamId] }),
      ])
    },
  })

  const statusMeta =
    status === 'pending'
      ? { label: '待审批', variant: 'default' as const, icon: ShieldAlert }
      : status === 'approved'
        ? { label: '已允许本次', variant: 'secondary' as const, icon: ShieldCheck }
        : status === 'always_allowed'
          ? { label: '始终允许', variant: 'secondary' as const, icon: ShieldCheck }
          : status === 'rejected'
            ? { label: '已拒绝', variant: 'destructive' as const, icon: ShieldX }
            : status === 'expired'
              ? { label: '已过期', variant: 'outline' as const, icon: Clock }
              : { label: '已取消', variant: 'outline' as const, icon: ShieldX }
  const StatusIcon = statusMeta.icon

  return (
    <article id={`row-${row.id}`} className="dsh-message dsh-assistant">
      <section className="chat-approval-card" data-status={status} aria-label={`写操作审批：${summary}`}>
        <div className="chat-approval-head">
          <StatusIcon className="size-4 shrink-0" aria-hidden="true" />
          <Badge variant="outline">{botDomainLabel(toolDomain)}</Badge>
          <strong className="min-w-0 flex-1 wrap-break-word">{summary}</strong>
          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
        </div>
        <p className="small muted">
          {row.speakerName ? `${row.speakerName} 请求执行 ` : '请求执行 '}
          <code className="font-mono">{toolName}</code>
          {isPending && expiresAt ? ` · 有效期至 ${formatDateTime(expiresAt)}` : ''}
        </p>
        {argsText && (
          <details className="chat-approval-args">
            <summary className="small quiet cursor-pointer">查看调用参数</summary>
            <pre className="chat-pre-box">{argsText}</pre>
          </details>
        )}
        {isPending && !readOnly && approvalId && (
          <div className="chat-approval-actions-wrap">
            <Input
              aria-label="审批备注（选填）"
              placeholder="可选审批备注（例如：仅测试环境生效）"
              maxLength={300}
              value={note}
              disabled={decide.isPending}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="chat-approval-buttons">
              <Button type="button" size="sm" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>
                {decide.isPending && decide.variables === 'approve' ? '提交中…' : '允许本次'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={decide.isPending}
                onClick={() => decide.mutate('always_allow')}
              >
                {decide.isPending && decide.variables === 'always_allow' ? '提交中…' : '始终允许'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={decide.isPending}
                onClick={() => decide.mutate('reject')}
              >
                {decide.isPending && decide.variables === 'reject' ? '提交中…' : '拒绝'}
              </Button>
            </div>
            <p className="small quiet">等待审批不会阻塞会话，你可以继续发送消息。</p>
            {decide.isError && (
              <p role="alert" className="field-error">
                {describeRequestError(decide.error).description}
              </p>
            )}
          </div>
        )}
        {!isPending && (decidedByName || decisionNote) && (
          <p className="small muted">
            {decidedByName ? `由 ${decidedByName} 处理` : '已处理'}
            {decisionNote ? ` · 备注：${decisionNote}` : ''}
          </p>
        )}
      </section>
    </article>
  )
}

function SubagentStatusRow({
  row,
  teamId,
  chatId,
  readOnly,
}: {
  row: BotChatRow
  teamId: string
  chatId: string
  readOnly: boolean
}) {
  const client = useQueryClient()
  const { showToast } = useToast()
  const subagentRunId = readString(row.body, 'subagentRunId')
  const label = readString(row.body, 'label') || '后台子任务'
  const goal = readString(row.body, 'goal')
  const status = readString(row.body, 'status') || 'running'
  const summary = readString(row.body, 'summary')
  const failureMessage = readString(row.body, 'failureMessage')
  const isActive = status === 'queued' || status === 'running' || status === 'waiting_approval'

  const stop = useMutation({
    mutationFn: () => apiClient.stopBotRun(subagentRunId, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async () => {
      showToast(`已请求停止后台任务「${label}」`, 'success')
      await Promise.all([
        syncBotChatRowsDelta(client, chatId),
        client.invalidateQueries({ queryKey: [...chatDetailQueryKey, chatId] }),
        client.invalidateQueries({ queryKey: [...chatsQueryKey, teamId] }),
      ])
    },
  })

  const statusText =
    status === 'queued'
      ? '排队中'
      : status === 'running'
        ? '后台执行中'
        : status === 'waiting_approval'
          ? '等待审批'
          : status === 'succeeded'
            ? '已完成'
            : status === 'stopped'
              ? '已停止'
              : '执行失败'

  return (
    <article id={`row-${row.id}`} className="dsh-message dsh-assistant">
      <section className="chat-subagent-card" data-status={status} aria-label={`后台子任务：${label}`}>
        <div className="chat-subagent-head">
          {isActive ? (
            <LoaderCircle className="size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
          ) : (
            <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <strong className="min-w-0 flex-1 wrap-break-word">{label}</strong>
          <Badge variant={status === 'failed' ? 'destructive' : isActive ? 'secondary' : 'outline'}>{statusText}</Badge>
          {isActive && !readOnly && subagentRunId && (
            <Button type="button" size="xs" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>
              <Square className="size-3" aria-hidden="true" />
              {stop.isPending ? '停止中…' : '停止'}
            </Button>
          )}
        </div>
        {goal && <p className="small muted wrap-break-word">{goal}</p>}
        {summary && (
          <details className="chat-subagent-summary" open={status === 'succeeded'}>
            <summary className="small quiet cursor-pointer">任务结果摘要</summary>
            <div className="pt-2">
              <ConversationMarkdown text={summary} running={false} compact />
            </div>
          </details>
        )}
        {failureMessage && (
          <p role="alert" className="chat-inline-error">
            {failureMessage}
          </p>
        )}
        {stop.isError && (
          <p role="alert" className="field-error">
            {describeRequestError(stop.error).description}
          </p>
        )}
      </section>
    </article>
  )
}

function RoutineBannerRow({ row }: { row: BotChatRow }) {
  const routineName = readString(row.body, 'routineName') || '自动化任务'
  const triggerKind = readString(row.body, 'triggerKind')
  const executionMode = readString(row.body, 'executionMode')
  const summary = readString(row.body, 'summary')
  return (
    <article id={`row-${row.id}`} className="chat-routine-banner">
      <div className="chat-routine-pill">
        {triggerKind === 'event' ? (
          <Zap className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        ) : (
          <Clock className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        )}
        <strong>{routineName}</strong>
        <Badge variant="outline">{triggerKind === 'event' ? '事件触发' : '定时任务'}</Badge>
        <span className="small quiet">{executionMode === 'alongside' ? '独立运行' : '会话内'}</span>
        <time className="small quiet" dateTime={row.createdAt}>
          {clock.format(new Date(row.createdAt))}
        </time>
      </div>
      {summary && <p className="small muted mt-1">{summary}</p>}
    </article>
  )
}

function DividerRow({ row }: { row: BotChatRow }) {
  const label = readString(row.body, 'label') || '已开启新上下文，以上历史不再送入模型'
  const triggeredByName = readString(row.body, 'triggeredByName')
  return (
    <div id={`row-${row.id}`} className="chat-divider" role="separator" aria-label={label}>
      <span>
        {label}
        {triggeredByName ? ` · ${triggeredByName}` : ''}
      </span>
    </div>
  )
}

function SystemNoticeRow({ row }: { row: BotChatRow }) {
  const level = readString(row.body, 'level') || 'info'
  const text = readString(row.body, 'text')
  return (
    <div id={`row-${row.id}`} className="chat-system-notice" data-level={level} role="status">
      {level === 'error' || level === 'warning' ? (
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <Info className="size-4 shrink-0" aria-hidden="true" />
      )}
      <span className="wrap-break-word">{text}</span>
    </div>
  )
}

/**
 * 渲染单源会话记录流中的任意一行（用户消息、助手回复、工具步骤、非阻塞审批卡片、后台子代理卡片、自动化横幅、上下文分割线、系统通知）。
 * @param props 记录行、所属团队与会话、是否展示发言人名及只读状态。
 * @returns 对应行类型的结构化视图。
 */
export function ChatRowItem({
  row,
  teamId,
  chatId,
  showSpeaker,
  readOnly,
}: {
  row: BotChatRow
  teamId: string
  chatId: string
  showSpeaker: boolean
  readOnly: boolean
}) {
  switch (row.kind) {
    case 'user_message':
      return <UserMessageRow row={row} chatId={chatId} showSpeaker={showSpeaker} />
    case 'assistant_message':
      return <AssistantMessageRow row={row} showSpeaker={showSpeaker} />
    case 'tool_call':
      return <ToolCallRow row={row} />
    case 'approval_card':
      return <ApprovalCardRow row={row} teamId={teamId} chatId={chatId} readOnly={readOnly} />
    case 'subagent_status':
      return <SubagentStatusRow row={row} teamId={teamId} chatId={chatId} readOnly={readOnly} />
    case 'routine_banner':
      return <RoutineBannerRow row={row} />
    case 'divider':
      return <DividerRow row={row} />
    case 'system_notice':
      return <SystemNoticeRow row={row} />
    default:
      return null
  }
}
