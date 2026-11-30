import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router'
import { BotAvatar } from '@/features/bots/ui/bot-avatar'
import { BotSettingsPanel } from '@/features/bots/ui/bot-settings-panel'
import { botDetailQueryOptions } from '@/features/bots/api/queries'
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
  AlertDialogTrigger,
} from '@/shared/ui/controls/alert-dialog'
import { Button, buttonVariants } from '@/shared/ui/controls/button'
import { Input } from '@/shared/ui/controls/input'
import { Select } from '@/shared/ui/controls/select'
import { Textarea } from '@/shared/ui/controls/textarea'
import { useToast } from '@/shared/ui/toast'
import { useGroupMemberChoices } from '../api/group-members'
import { botChatDetailOptions, chatsQueryKey, type BotChatDetail } from '../api/queries'
import { ConversationIcon } from './conversation-icon'
import './conversation-settings.css'

type MembershipChange = { action: 'add' | 'remove'; memberId: string; memberKind: 'user' | 'bot' }

/**
 * 会话右侧设置抽屉：私聊展示关联智能体配置、写工具放行规则与长期记忆；
 * 群聊额外提供名称/协作说明/默认智能体编辑、成员管理、归档/恢复与软删除确认。
 * @param props 已加载的会话详情、当前用户、头像、关闭回调与只读标记。
 * @returns 右侧设置抽屉，挂载时聚焦关闭按钮；有未保存修改时关闭前确认。
 */
export function ConversationSettings({
  room,
  userId,
  avatar,
  onClose,
  readOnly,
}: {
  room: BotChatDetail
  userId: string
  avatar: ReactNode
  onClose: () => void
  readOnly: boolean
}) {
  const client = useQueryClient()
  const close = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const requestClose = () => {
    if (panel.current?.querySelector('[data-settings-pending="true"]')) return
    if (panel.current?.querySelector('[data-settings-dirty="true"]')) setDiscardOpen(true)
    else onClose()
  }
  const bots = room.members.filter((member) => member.memberKind === 'bot')
  const primary = room.kind === 'dm' ? bots[0] : undefined
  const botQuery = useQuery(botDetailQueryOptions(primary?.memberId ?? ''))
  const bot = botQuery.data?.data
  const subtitle = room.kind === 'dm' ? bot?.responsibility : room.instructions
  const refreshRoom = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: botChatDetailOptions(room.id).queryKey }),
      client.invalidateQueries({ queryKey: [...chatsQueryKey, room.teamId] }),
    ])
  useEffect(() => {
    close.current?.focus()
  }, [])

  return (
    <aside
      ref={panel}
      className="chat-settings-panel work-task-panel conversation-settings-panel"
      aria-label="会话设置"
      onKeyDownCapture={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
        ) {
          event.preventDefault()
          event.stopPropagation()
          requestClose()
        }
      }}
    >
      <div className="row">
        <h3>会话设置</h3>
        <span className="spacer" />
        <Button
          unstyled
          type="button"
          ref={close}
          variant="ghost"
          size="icon"
          className="icon-btn"
          aria-label="关闭会话设置"
          onClick={requestClose}
        >
          <ConversationIcon name="close" />
        </Button>
      </div>
      <div className="settings-room-identity">
        {avatar}
        <strong>{bot?.name ?? room.name}</strong>
        {subtitle && <p className="settings-room-subtitle">{subtitle}</p>}
      </div>
      {room.kind === 'group' && (
        <GroupSettingsFields
          room={room}
          userId={userId}
          canManage={room.canManageGroup && !readOnly}
          onSaved={() => void refreshRoom()}
        />
      )}
      {bots.map((member) => (
        <BotSettingsPanel
          key={member.memberId}
          botId={member.memberId}
          name={member.name}
          userId={userId}
          showName={room.kind === 'group'}
          onChanged={() => void refreshRoom()}
        />
      ))}
      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃尚未保存的修改？</AlertDialogTitle>
            <AlertDialogDescription>关闭会清除侧栏中尚未保存的设置。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续编辑</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>放弃修改</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}

function GroupSettingsFields({
  room,
  userId,
  canManage,
  onSaved,
}: {
  room: BotChatDetail
  userId: string
  canManage: boolean
  onSaved: () => void
}) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const [editing, setEditing] = useState(false)
  const [managing, setManaging] = useState(false)
  const [name, setName] = useState(room.name)
  const [defaultBotId, setDefaultBotId] = useState(room.botId ?? '')
  const [instructions, setInstructions] = useState(room.instructions)
  const [memberId, setMemberId] = useState('')
  const manageMembers = useRef<HTMLButtonElement>(null)
  const choices = useGroupMemberChoices(room.teamId)
  const existingIds = new Set(room.members.map((member) => `${member.memberKind}:${member.memberId}`))
  const available = [
    ...choices.users.map((member) => ({ id: member.userId, label: `${member.name}（成员）`, kind: 'user' as const })),
    ...choices.bots.map((bot) => ({ id: bot.id, label: `${bot.name}（智能体）`, kind: 'bot' as const })),
  ].filter(({ id, kind }) => !existingIds.has(`${kind}:${id}`))
  const selected = available.find(({ id, kind }) => `${kind}:${id}` === memberId)

  const save = useMutation({
    mutationFn: () =>
      apiClient.updateBotGroup(
        room.id,
        {
          name: name.trim(),
          instructions: instructions.trim(),
          defaultBotId: defaultBotId || null,
        },
        { idempotencyKey: createIdempotencyKey() },
      ),
    onSuccess: (result) => {
      client.setQueryData(botChatDetailOptions(room.id).queryKey, result)
      setEditing(false)
      showToast('群聊设置已保存', 'success')
      onSaved()
    },
  })

  const membership = useMutation({
    mutationFn: (change: MembershipChange) =>
      apiClient.updateBotChatMember(
        room.id,
        change.action,
        { memberId: change.memberId, memberKind: change.memberKind },
        { idempotencyKey: createIdempotencyKey() },
      ),
    onSuccess: (result, change) => {
      client.setQueryData(botChatDetailOptions(room.id).queryKey, result)
      void client.invalidateQueries({ queryKey: [...chatsQueryKey, room.teamId] })
      setMemberId('')
      showToast(change.action === 'add' ? '已添加成员' : '已移出成员', 'success')
      if (change.action === 'remove') manageMembers.current?.focus()
    },
  })

  const archiveToggle = useMutation({
    mutationFn: (archived: boolean) =>
      apiClient.setBotChatArchived(room.id, archived, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: (result, archived) => {
      client.setQueryData(botChatDetailOptions(room.id).queryKey, result)
      void client.invalidateQueries({ queryKey: [...chatsQueryKey, room.teamId] })
      showToast(archived ? '群聊已归档' : '群聊已恢复', 'success')
    },
  })

  const removeGroup = useMutation({
    mutationFn: () => apiClient.removeBotGroup(room.id, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: [...chatsQueryKey, room.teamId] })
      showToast('群聊已删除', 'success')
      void navigate('/collaboration', { replace: true })
    },
  })

  const dirty =
    editing && (name !== room.name || instructions !== room.instructions || defaultBotId !== (room.botId ?? ''))

  return (
    <>
      <section
        className="settings-section"
        data-settings-dirty={dirty || undefined}
        data-settings-pending={save.isPending || undefined}
      >
        <div className="settings-section-row">
          <h4>群聊信息</h4>
          {canManage && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={editing}
              onClick={() => setEditing(!editing)}
            >
              {editing ? '收起' : '编辑'}
            </Button>
          )}
        </div>
        {!editing && (
          <p className="small muted whitespace-pre-wrap wrap-break-word">
            {room.instructions || '尚未设置群聊协作说明'}
          </p>
        )}
        {editing && canManage && (
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault()
              if (!save.isPending && name.trim()) save.mutate()
            }}
          >
            <label className="field full">
              <span>群聊名称</span>
              <Input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="field full">
              <span>默认响应智能体</span>
              <Select value={defaultBotId} onChange={(event) => setDefaultBotId(event.target.value)}>
                <option value="">不指定（仅 @ 点名时响应）</option>
                {room.members
                  .filter(({ memberKind }) => memberKind === 'bot')
                  .map((member) => (
                    <option key={member.memberId} value={member.memberId}>
                      {member.name}
                    </option>
                  ))}
              </Select>
            </label>
            <label className="field full">
              <span>协作说明</span>
              <Textarea
                maxLength={4000}
                rows={3}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </label>
            <div className="form-actions full">
              <Button type="submit" size="sm" disabled={save.isPending || !name.trim()}>
                {save.isPending ? '保存中…' : '保存设置'}
              </Button>
            </div>
          </form>
        )}
      </section>

      <section className="settings-section">
        <div className="settings-section-row">
          <h4>成员（{room.members.length}）</h4>
          {canManage && (
            <Button
              ref={manageMembers}
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={managing}
              onClick={() => setManaging(!managing)}
            >
              {managing ? '收起' : '管理'}
            </Button>
          )}
        </div>
        <ul>
          {room.members.map((member) => (
            <li className="settings-member" key={`${member.memberKind}:${member.memberId}`}>
              {member.memberKind === 'bot' && (
                <BotAvatar
                  botId={member.memberId}
                  avatarKey={member.avatar ?? null}
                  enabled={member.botAvailability !== 'disabled'}
                />
              )}
              <span>
                {member.name}
                <small>{member.memberKind === 'bot' ? member.responsibility || '智能体' : '团队成员'}</small>
              </span>
              {room.botId === member.memberId && <span className="team-tag">默认</span>}
              {managing && canManage && member.memberId !== userId && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button type="button" size="xs" variant="outline" disabled={membership.isPending}>
                      移出
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>移出「{member.name}」？</AlertDialogTitle>
                      <AlertDialogDescription>
                        {member.memberKind === 'bot'
                          ? '该智能体将离开群聊，不再响应后续消息。'
                          : '该成员将无法继续访问此群聊及历史记录。'}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>取消</AlertDialogCancel>
                      <AlertDialogAction
                        className={buttonVariants({ variant: 'destructive' })}
                        onClick={() =>
                          membership.mutate({
                            action: 'remove',
                            memberId: member.memberId,
                            memberKind: member.memberKind,
                          })
                        }
                      >
                        确认移出
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </li>
          ))}
        </ul>
        {managing && canManage && choices.pending && <p className="small muted">加载候选成员…</p>}
        {managing &&
          canManage &&
          (choices.error ? (
            <Button type="button" variant="ghost" size="sm" onClick={choices.retry}>
              重试加载候选成员
            </Button>
          ) : (
            <div className="work-gap">
              <label className="field">
                <span>添加成员或智能体</span>
                <Select value={memberId} onChange={(event) => setMemberId(event.target.value)}>
                  <option value="">请选择</option>
                  {available.map((item) => (
                    <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>
                      {item.label}
                    </option>
                  ))}
                </Select>
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!selected || membership.isPending}
                onClick={() => {
                  if (selected) membership.mutate({ action: 'add', memberId: selected.id, memberKind: selected.kind })
                }}
              >
                添加
              </Button>
              {choices.more && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={choices.loadingMore}
                  onClick={choices.loadMore}
                >
                  加载更多智能体
                </Button>
              )}
            </div>
          ))}
      </section>

      {canManage && (
        <section className="settings-section" aria-label="群聊状态与删除">
          <div className="settings-section-row">
            <h4>群聊管理</h4>
          </div>
          <div className="flex flex-wrap gap-2">
            {room.archivedAt ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={archiveToggle.isPending || removeGroup.isPending}
                onClick={() => archiveToggle.mutate(false)}
              >
                <ArchiveRestore className="size-3.5" aria-hidden="true" />
                {archiveToggle.isPending ? '恢复中…' : '取消归档'}
              </Button>
            ) : (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={archiveToggle.isPending || removeGroup.isPending}
                  >
                    <Archive className="size-3.5" aria-hidden="true" />
                    归档群聊
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>归档群聊「{room.name}」？</AlertDialogTitle>
                    <AlertDialogDescription>
                      归档后群聊会变为只读并暂停其自动化任务，后续可随时在已归档列表中恢复。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction onClick={() => archiveToggle.mutate(true)}>确认归档</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={archiveToggle.isPending || removeGroup.isPending}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  删除群聊
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>删除群聊「{room.name}」？</AlertDialogTitle>
                  <AlertDialogDescription>
                    删除后所有成员都将看不到此群聊，运行中的任务会被停止，自动化任务会被暂停，此操作不可恢复。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction
                    className={buttonVariants({ variant: 'destructive' })}
                    onClick={() => removeGroup.mutate()}
                  >
                    确认删除
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </section>
      )}

      {(save.error || membership.error || archiveToggle.error || removeGroup.error) && (
        <p className="field-error" role="alert">
          {describeRequestError(save.error ?? membership.error ?? archiveToggle.error ?? removeGroup.error).description}
        </p>
      )}
    </>
  )
}
