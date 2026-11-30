import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock, RotateCcw, ShieldAlert } from 'lucide-react'
import {
  botChatDetailOptions,
  botChatRowsOptions,
  chatsQueryKey,
  loadEarlierBotChatRows,
  syncBotChatRowsDelta,
} from '@/features/conversations/api/queries'
import { ChatMessages } from '@/features/conversations/ui/chat-messages'
import { ChatRoutinesPanel } from '@/features/conversations/ui/chat-routines-panel'
import { ConversationAvatar } from '@/features/conversations/ui/conversation-avatar'
import { ConversationComposer } from '@/features/conversations/ui/conversation-composer'
import { ConversationIcon } from '@/features/conversations/ui/conversation-icon'
import { ConversationSettings } from '@/features/conversations/ui/conversation-settings'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import { PageError } from '@/shared/ui/page-state'
import { useToast } from '@/shared/ui/toast'
import { ConversationMessagesSkeleton, ConversationRoomSkeleton } from './conversation-loading'

/**
 * 云端 GrokBot 单一时间线会话工作区：展示持续记录流、顶部新上下文入口、自动化任务抽屉与会话设置抽屉。
 * @param props 当前会话标识、用户与只读状态、窄屏列表开关及可选预填技能。
 * @returns 会话主面板和按需展开的右侧面板。
 */
export function ConversationRoom({
  id,
  userId,
  readOnly,
  listToggle,
  initialSkillId,
  onSkillUsed,
}: {
  id: string
  userId: string
  readOnly: boolean
  listToggle: ReactNode
  initialSkillId?: string
  onSkillUsed: () => void
}) {
  const client = useQueryClient()
  const { showToast } = useToast()
  const [panel, setPanel] = useState<'settings' | 'routines' | null>(null)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const settingsOpener = useRef<HTMLElement>(null)
  const routinesOpener = useRef<HTMLElement>(null)

  const detail = useQuery(botChatDetailOptions(id))
  const rowsQuery = useQuery({ ...botChatRowsOptions(id), enabled: detail.isSuccess })

  // 兜底轻量轮询：仅当有前台或后台运行进行中时低频补齐，常规实时更新由 SSE 驱动。
  const hasLiveRuns = (detail.data?.data.activeRuns.length ?? 0) > 0
  useEffect(() => {
    if (!hasLiveRuns) return
    const timer = setInterval(() => {
      void syncBotChatRowsDelta(client, id).catch(() => undefined)
      void client.invalidateQueries({ queryKey: botChatDetailOptions(id).queryKey })
    }, 3_000)
    return () => clearInterval(timer)
  }, [client, hasLiveRuns, id])

  const stop = useMutation({
    mutationFn: (runId: string) => apiClient.stopBotRun(runId, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async () => {
      showToast('已请求停止生成', 'success')
      await Promise.all([
        syncBotChatRowsDelta(client, id),
        client.invalidateQueries({ queryKey: botChatDetailOptions(id).queryKey }),
      ])
    },
  })

  const newContext = useMutation({
    mutationFn: () => apiClient.startNewBotContext(id, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async () => {
      showToast('已开启新上下文，以上历史仍保留但不再送入模型', 'success')
      await Promise.all([
        syncBotChatRowsDelta(client, id),
        client.invalidateQueries({ queryKey: botChatDetailOptions(id).queryKey }),
        client.invalidateQueries({ queryKey: chatsQueryKey }),
      ])
    },
  })

  const closePanel = useCallback(() => {
    const previous = panel
    setPanel(null)
    if (previous === 'settings') settingsOpener.current?.focus()
    if (previous === 'routines') routinesOpener.current?.focus()
  }, [panel])

  useEffect(() => {
    if (!panel) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
      )
        return
      closePanel()
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [panel, closePanel])

  if (detail.isPending) return <ConversationRoomSkeleton listToggle={listToggle} readOnly={readOnly} />
  if (detail.isError)
    return <PageError title="会话加载失败" error={detail.error} onRetry={() => void detail.refetch()} />

  const room = detail.data.data
  const effectiveReadOnly = readOnly || !room.canWrite
  const bots = room.members.filter(({ memberKind }) => memberKind === 'bot')
  const defaultBot = bots.find(({ memberId }) => memberId === room.botId) ?? bots[0]
  const orderedBots = defaultBot
    ? [defaultBot, ...bots.filter(({ memberId }) => memberId !== defaultBot.memberId)]
    : bots
  const avatar = (
    <ConversationAvatar
      kind={room.kind}
      bots={orderedBots.map((member) => ({
        id: member.memberId,
        avatarKey: member.avatar,
        enabled: member.botAvailability !== 'disabled',
      }))}
    />
  )

  const foregroundRun = room.activeRuns.find(
    (run) => run.runMode === 'chat' && (run.status === 'running' || run.status === 'queued'),
  )
  const subagentCount = room.activeRuns.filter((run) => run.runMode === 'subagent').length
  const rows = rowsQuery.data?.data.items ?? []
  const hasMore = rowsQuery.data?.data.hasMore ?? false

  async function handleLoadEarlier() {
    if (loadingEarlier) return
    setLoadingEarlier(true)
    try {
      await loadEarlierBotChatRows(client, id)
    } catch (error) {
      showToast(describeRequestError(error).description, 'error')
    } finally {
      setLoadingEarlier(false)
    }
  }

  function toggleSettings(opener: HTMLElement) {
    settingsOpener.current = opener
    setPanel((current) => (current === 'settings' ? null : 'settings'))
  }

  function toggleRoutines(opener: HTMLElement) {
    routinesOpener.current = opener
    setPanel((current) => (current === 'routines' ? null : 'routines'))
  }

  const title = (
    <>
      <span className="dsh-title-avatar">{avatar}</span>
      <span className="dsh-title-text">
        <strong className="flex items-center gap-1.5">
          <span className="truncate">{room.name}</span>
          {room.archivedAt && <Badge variant="outline">已归档</Badge>}
        </strong>
        <small>
          {room.kind === 'group'
            ? `${room.members.length} 位成员 · ${defaultBot ? `默认 ${defaultBot.name}` : '仅 @ 响应'}`
            : defaultBot?.responsibility || '云端智能体'}
        </small>
      </span>
    </>
  )

  return (
    <>
      <section className="conversation-main dsh-chat" aria-label="当前会话">
        <header className="dsh-chat-header">
          <div className="dsh-title-row">
            {listToggle}
            <Button
              unstyled
              type="button"
              className="dsh-title"
              aria-label={`${room.name}的会话设置`}
              onClick={(event) => toggleSettings(event.currentTarget)}
            >
              {title}
            </Button>
            <div className="dsh-title-actions">
              {foregroundRun && (
                <span className="dsh-running-pill">
                  <span className="dsh-pulse" aria-hidden="true" />
                  {foregroundRun.status === 'queued' ? '排队中' : '生成中'}
                </span>
              )}
              {subagentCount > 0 && <Badge variant="secondary">后台任务 {subagentCount}</Badge>}
              {room.pendingApprovalCount > 0 && (
                <Badge variant="default">
                  <ShieldAlert className="size-3" aria-hidden="true" />
                  待审批 {room.pendingApprovalCount}
                </Badge>
              )}
              {!effectiveReadOnly && !room.archivedAt && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={newContext.isPending}
                  title="开启新上下文（保留历史但不再送入模型）"
                  onClick={() => newContext.mutate()}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span className="max-sm:sr-only">{newContext.isPending ? '切换中…' : '新上下文'}</span>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant={panel === 'routines' ? 'secondary' : 'ghost'}
                aria-label="自动化任务"
                aria-pressed={panel === 'routines'}
                title="自动化任务"
                onClick={(event) => toggleRoutines(event.currentTarget)}
              >
                <Clock className="size-3.5" aria-hidden="true" />
                <span className="max-sm:sr-only">自动化</span>
                {room.routineCount > 0 && <span className="counter">{room.routineCount}</span>}
              </Button>
              <Button
                unstyled
                type="button"
                className="dsh-icon-btn"
                aria-label="会话设置"
                aria-pressed={panel === 'settings'}
                title="会话设置"
                onClick={(event) => toggleSettings(event.currentTarget)}
              >
                <ConversationIcon name="settings" />
              </Button>
            </div>
          </div>
        </header>

        <div className="dsh-scroll-area">
          {rowsQuery.isPending && <ConversationMessagesSkeleton />}
          {rowsQuery.isError && (
            <PageError
              title="会话记录加载失败"
              error={rowsQuery.error}
              retrying={rowsQuery.isFetching}
              onRetry={() => void rowsQuery.refetch()}
            />
          )}
          {rowsQuery.isSuccess && (
            <ChatMessages
              teamId={room.teamId}
              chatId={room.id}
              roomName={room.name}
              showSpeakers={room.kind === 'group'}
              intro={room.kind === 'group' ? room.instructions : (defaultBot?.responsibility ?? undefined)}
              avatar={avatar}
              rows={rows}
              hasEarlier={hasMore}
              loadingEarlier={loadingEarlier}
              loadEarlier={() => void handleLoadEarlier()}
              readOnly={effectiveReadOnly}
            />
          )}
          {(stop.isError || newContext.isError) && (
            <p className="dsh-readonly-note" role="alert">
              {describeRequestError(stop.error ?? newContext.error).description}
            </p>
          )}
          <ConversationComposer
            room={room}
            readOnly={effectiveReadOnly}
            initialSkillId={initialSkillId}
            runningId={foregroundRun?.id}
            isStopping={stop.isPending}
            onStop={(runId) => stop.mutate(runId)}
            onSent={() => {
              if (initialSkillId) onSkillUsed()
              void Promise.all([
                syncBotChatRowsDelta(client, id),
                client.invalidateQueries({ queryKey: botChatDetailOptions(id).queryKey }),
                client.invalidateQueries({ queryKey: [...chatsQueryKey, room.teamId] }),
              ])
            }}
          />
        </div>
      </section>

      {panel === 'routines' && <ChatRoutinesPanel room={room} readOnly={effectiveReadOnly} onClose={closePanel} />}
      {panel === 'settings' && (
        <ConversationSettings
          room={room}
          userId={userId}
          avatar={avatar}
          onClose={closePanel}
          readOnly={effectiveReadOnly}
        />
      )}
    </>
  )
}
