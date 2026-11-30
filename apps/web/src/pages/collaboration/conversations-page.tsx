import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, MessageSquare, ShieldAlert, UsersRound } from 'lucide-react'
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router'
import { botChatsOptions, chatsQueryKey } from '@/features/conversations/api/queries'
import { useBotStream } from '@/features/conversations/api/use-bot-stream'
import { ChatApprovalsView } from '@/features/conversations/ui/chat-approvals-view'
import { ConversationAvatar } from '@/features/conversations/ui/conversation-avatar'
import { ConversationIcon } from '@/features/conversations/ui/conversation-icon'
import { DirectConversationPicker } from '@/features/conversations/ui/direct-conversation-picker'
import { NewGroupDialog } from '@/features/conversations/ui/new-group-dialog'
import { useSession } from '@/features/identity/model/session'
import { cn } from '@/shared/lib/utils'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/shared/ui/controls/dropdown-menu'
import { Input } from '@/shared/ui/controls/input'
import { EmptyState, PageError } from '@/shared/ui/page-state'
import { CollaborationPageSkeleton, ConversationListSkeleton, ConversationRoomSkeleton } from './conversation-loading'
import { ConversationRoom } from './conversation-room'

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })

function TeamConversations({
  teamId,
  id,
  userId,
  readOnly,
}: {
  teamId: string
  id?: string
  userId: string
  readOnly: boolean
}) {
  const [filter, setFilter] = useState('')
  const [includeArchived, setIncludeArchived] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [newDirectOpen, setNewDirectOpen] = useState(false)
  const [newGroupOpen, setNewGroupOpen] = useState(false)

  const conversationOpener = useRef<HTMLButtonElement>(null)
  const client = useQueryClient()
  const listToggleRef = useRef<HTMLButtonElement>(null)
  const listCloseRef = useRef<HTMLButtonElement>(null)
  const navigate = useNavigate()
  const openNavigation = useOutletContext<(opener: HTMLElement | null) => void>()
  const [params, setParams] = useSearchParams()
  const isApprovals = params.get('view') === 'approvals'
  const linkedSkill = params.get('skill') ?? undefined
  const skillSearch = linkedSkill ? `?skill=${encodeURIComponent(linkedSkill)}` : ''

  const list = useQuery(botChatsOptions(teamId, useDeferredValue(filter.trim()), includeArchived))
  const rooms = list.data?.data.items ?? []
  const totalPendingApprovals = list.data?.data.totalPendingApprovals ?? 0
  const defaultId = !isApprovals && !linkedSkill && !filter ? rooms[0]?.id : undefined
  const selectedId = id ?? defaultId

  // 订阅团队单连接 SSE，实时同步会话列表、当前会话记录行与待审批计数。
  useBotStream(teamId, isApprovals ? undefined : selectedId)

  const showListErrorInMain = !isApprovals && !selectedId && rooms.length === 0 && list.isError
  const hasNoConversations = list.isSuccess && rooms.length === 0 && !filter && !includeArchived
  let emptyDescription = '从左侧选择一位智能体或群聊开始协作。'
  if (hasNoConversations) {
    emptyDescription = readOnly
      ? '加入群聊或由成员发起对话后，可在这里查看。'
      : '点击左上角加号，与智能体开启私聊或新建群聊。'
  } else if (linkedSkill) {
    emptyDescription = '选择已配置这项技能的会话，技能会自动填入输入框。'
  }

  useEffect(() => {
    if (!id && defaultId) void navigate(`/collaboration/${defaultId}`, { replace: true })
  }, [defaultId, id, navigate])

  const closeList = () => {
    setListOpen(false)
    listToggleRef.current?.focus()
  }

  useEffect(() => {
    if (listOpen) listCloseRef.current?.focus()
  }, [listOpen])

  const listToggle = (
    <Button
      unstyled
      ref={listToggleRef}
      type="button"
      className="dsh-icon-btn dsh-room-toggle"
      aria-label="打开会话列表"
      aria-expanded={listOpen}
      aria-controls="team-conversations"
      onClick={() => setListOpen(true)}
    >
      <ConversationIcon name="menu" />
    </Button>
  )

  return (
    <div
      className={cn('collab-layout live-conversations', listOpen && 'mobile-rooms-open')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && listOpen && !newDirectOpen && !newGroupOpen && !event.defaultPrevented) {
          closeList()
        }
      }}
    >
      <h1 className="sr-only">协作</h1>
      {listOpen && (
        <Button
          type="button"
          unstyled
          className="mobile-rooms-backdrop"
          variant="ghost"
          tabIndex={-1}
          aria-label="关闭会话列表"
          onClick={closeList}
        />
      )}
      <aside className="conversation-list" aria-label="会话列表" id="team-conversations">
        <div className="row conv-tools">
          <Button
            unstyled
            type="button"
            className="icon-btn mobile-menu"
            aria-label="打开导航"
            onClick={() => {
              setListOpen(false)
              openNavigation(listToggleRef.current)
            }}
          >
            <ConversationIcon name="menu" />
          </Button>
          <label className="search">
            <ConversationIcon name="search" />
            <Input
              type="search"
              className="conversation-search-input h-auto border-0 bg-transparent p-0 shadow-none focus-visible:ring-0"
              aria-label="搜索会话"
              placeholder="搜索私聊或群聊"
              value={filter}
              maxLength={80}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
          {!readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button unstyled type="button" ref={conversationOpener} className="icon-btn" aria-label="新建会话">
                  <ConversationIcon name="plus" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={8}>
                <DropdownMenuItem className="min-h-10 gap-3 px-3" onSelect={() => setNewDirectOpen(true)}>
                  <MessageSquare className="size-4 shrink-0" aria-hidden="true" />
                  私聊智能体
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-10 gap-3 px-3" onSelect={() => setNewGroupOpen(true)}>
                  <UsersRound className="size-4 shrink-0" aria-hidden="true" />
                  新建群聊
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            unstyled
            type="button"
            className={cn('icon-btn conv-filter-trigger', includeArchived && 'is-active')}
            aria-label={includeArchived ? '隐藏已归档群聊' : '显示已归档群聊'}
            aria-pressed={includeArchived}
            title={includeArchived ? '隐藏已归档群聊' : '显示已归档群聊'}
            onClick={() => setIncludeArchived((value) => !value)}
          >
            <Archive className="size-4" aria-hidden="true" />
          </Button>
          {listOpen && (
            <Button
              ref={listCloseRef}
              type="button"
              size="icon"
              variant="ghost"
              className="icon-btn"
              aria-label="收起会话列表"
              onClick={closeList}
            >
              <ConversationIcon name="close" />
            </Button>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          unstyled
          className={cn('inbox-link', isApprovals && 'active')}
          aria-pressed={isApprovals}
          onClick={() => {
            closeList()
            void navigate('/collaboration?view=approvals')
          }}
        >
          <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
          待审批
          <span className={cn('counter', totalPendingApprovals > 0 && 'text-primary font-semibold')}>
            {totalPendingApprovals}
          </span>
        </Button>

        {list.isPending && <ConversationListSkeleton />}
        {list.isError && !showListErrorInMain && (
          <div className="row flex-wrap small muted" role="status">
            会话列表加载失败
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={list.isFetching}
              onClick={() => void list.refetch()}
            >
              {list.isFetching ? '正在重试…' : '重试'}
            </Button>
          </div>
        )}
        {hasNoConversations && <EmptyState mascot="orbit" title="暂无会话" className="conversation-list-empty" />}
        {list.isSuccess && rooms.length === 0 && !hasNoConversations && (
          <div className="row flex-wrap small muted" role="status">
            没有匹配的会话
            {filter && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setFilter('')}>
                清除搜索
              </Button>
            )}
          </div>
        )}
        {rooms.map((room) => (
          <Button
            key={room.id}
            type="button"
            unstyled
            className={cn('conversation-item', !isApprovals && room.id === selectedId && 'active')}
            variant="ghost"
            aria-pressed={!isApprovals && room.id === selectedId}
            onClick={() => {
              closeList()
              void navigate(`/collaboration/${room.id}${skillSearch}`)
            }}
          >
            <span className="conversation-mark">
              <ConversationAvatar
                kind={room.kind}
                bots={
                  room.botId
                    ? [
                        {
                          id: room.botId,
                          avatarKey: room.botAvatarKey,
                          enabled: room.botAvailability !== 'disabled',
                        },
                      ]
                    : []
                }
              />
            </span>
            <span className="conversation-summary">
              <span className="conversation-title-row">
                <strong>{room.name}</strong>
                {room.lastRowAt && <time dateTime={room.lastRowAt}>{clock.format(new Date(room.lastRowAt))}</time>}
              </span>
              <span className="chat-sidebar-meta">
                <small className="min-w-0 flex-1 truncate">
                  {room.activeRunCount > 0 ? '运行中 · ' : ''}
                  {room.preview || (room.kind === 'group' ? `${room.memberCount} 位成员` : '还没有消息')}
                </small>
                {room.pendingApprovalCount > 0 && (
                  <Badge variant="default" className="shrink-0">
                    审批 {room.pendingApprovalCount}
                  </Badge>
                )}
                {room.archivedAt && (
                  <Badge variant="outline" className="shrink-0">
                    已归档
                  </Badge>
                )}
              </span>
            </span>
          </Button>
        ))}
      </aside>

      {selectedId && !isApprovals ? (
        <ConversationRoom
          key={selectedId}
          id={selectedId}
          initialSkillId={linkedSkill}
          onSkillUsed={() => {
            const updated = new URLSearchParams(params)
            updated.delete('skill')
            setParams(updated, { replace: true })
          }}
          userId={userId}
          readOnly={readOnly}
          listToggle={listToggle}
        />
      ) : list.isPending && !isApprovals ? (
        <ConversationRoomSkeleton listToggle={listToggle} readOnly={readOnly} />
      ) : (
        <section className="conversation-main dsh-chat">
          <header className="dsh-chat-header">
            <div className="dsh-title-row">{listToggle}</div>
          </header>
          {isApprovals ? (
            <ChatApprovalsView teamId={teamId} readOnly={readOnly} />
          ) : showListErrorInMain ? (
            <PageError
              title="会话列表加载失败"
              error={list.error}
              retrying={list.isFetching}
              onRetry={() => void list.refetch()}
            />
          ) : (
            <EmptyState
              mascot={hasNoConversations ? 'orbit' : undefined}
              icon={hasNoConversations ? undefined : <ConversationIcon name="chat" />}
              className={hasNoConversations ? 'conversation-main-empty' : undefined}
              title={hasNoConversations ? '还没有会话' : '选择会话'}
              description={emptyDescription}
              action={
                <Button asChild variant="outline">
                  <Link to="/capabilities/bots">查看智能体</Link>
                </Button>
              }
            />
          )}
        </section>
      )}

      {newDirectOpen && (
        <DirectConversationPicker
          teamId={teamId}
          onClose={() => setNewDirectOpen(false)}
          onOpened={() => {
            setNewDirectOpen(false)
            setListOpen(false)
          }}
          onRestoreFocus={() => {
            requestAnimationFrame(() => {
              const opener = conversationOpener.current
              opener?.focus()
              if (document.activeElement !== opener) listToggleRef.current?.focus()
            })
          }}
        />
      )}
      {newGroupOpen && (
        <NewGroupDialog
          teamId={teamId}
          userId={userId}
          onClose={() => {
            setNewGroupOpen(false)
            requestAnimationFrame(() => conversationOpener.current?.focus())
          }}
          onCreated={(room) => {
            setNewGroupOpen(false)
            closeList()
            void client.invalidateQueries({ queryKey: [...chatsQueryKey, teamId] })
            void navigate(`/collaboration/${room.id}${skillSearch}`)
          }}
        />
      )}
    </div>
  )
}

/**
 * 查看当前团队的云端 GrokBot 协作会话（私聊与群聊），切换团队时重置会话状态。
 * @returns 协作会话界面、加载骨架或无团队提示。
 */
export function Component() {
  const { currentTeam, user, role, isReady } = useSession()
  const { conversationId } = useParams()
  if (!isReady) return <CollaborationPageSkeleton />
  if (!currentTeam) return <EmptyState mascot="group" title="尚未选择团队" />
  return (
    <TeamConversations
      key={currentTeam.id}
      teamId={currentTeam.id}
      id={conversationId}
      userId={user.id}
      readOnly={role === 'viewer'}
    />
  )
}
