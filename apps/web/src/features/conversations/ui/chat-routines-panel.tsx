import { useEffect, useId, useRef, useState } from 'react'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock, Play, Plus, Trash2, Zap } from 'lucide-react'
import { BOT_ROUTINE_EVENTS, botRoutineEventLabel } from '@/features/bots/model/domains'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { formatDateTime } from '@/shared/lib/format'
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
import { Badge } from '@/shared/ui/controls/badge'
import { Button, buttonVariants } from '@/shared/ui/controls/button'
import { Input } from '@/shared/ui/controls/input'
import { Select } from '@/shared/ui/controls/select'
import { Switch } from '@/shared/ui/controls/switch'
import { Textarea } from '@/shared/ui/controls/textarea'
import { CompactListSkeleton } from '@/shared/ui/page-skeleton'
import { EmptyState, PageError } from '@/shared/ui/page-state'
import { useToast } from '@/shared/ui/toast'
import {
  botRoutinesOptions,
  chatDetailQueryKey,
  routinesQueryKey,
  syncBotChatRowsDelta,
  type BotChatDetail,
  type BotRoutine,
} from '../api/queries'
import { ConversationIcon } from './conversation-icon'

type EventKey = (typeof BOT_ROUTINE_EVENTS)[number]['key']

const CRON_PRESETS = [
  { label: '工作日早 9 点', value: '0 9 * * 1-5' },
  { label: '每日早 9 点', value: '0 9 * * *' },
  { label: '每小时整点', value: '0 * * * *' },
] as const

/**
 * 会话右侧的自动化任务（Routine）管理抽屉，支持 Cron 定时和 DevOps 平台事件触发。
 * @param props 当前会话、只读权限及关闭回调。
 * @returns 自动化任务列表、新建表单、启停开关、立即执行与删除确认。
 */
export function ChatRoutinesPanel({
  room,
  readOnly,
  onClose,
}: {
  room: BotChatDetail
  readOnly: boolean
  onClose: () => void
}) {
  const client = useQueryClient()
  const { showToast } = useToast()
  const closeRef = useRef<HTMLButtonElement>(null)
  const formId = useId()
  const bots = room.members.filter(({ memberKind }) => memberKind === 'bot')
  const defaultBotId = room.botId ?? bots[0]?.memberId ?? ''

  const [creating, setCreating] = useState(false)
  const [botId, setBotId] = useState(defaultBotId)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [triggerKind, setTriggerKind] = useState<'cron' | 'event'>('cron')
  const [cronExpression, setCronExpression] = useState('0 9 * * 1-5')
  const [timezone, setTimezone] = useState('Asia/Shanghai')
  const [eventType, setEventType] = useState<EventKey>('pipeline.run.failed')
  const [executionMode, setExecutionMode] = useState<'in_chat' | 'alongside'>('in_chat')

  const list = useQuery(botRoutinesOptions(room.teamId, { chatId: room.id }))
  const items = list.data?.data.items ?? []

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  const invalidate = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: [...routinesQueryKey, room.teamId] }),
      client.invalidateQueries({ queryKey: [...chatDetailQueryKey, room.id] }),
    ])

  const create = useMutation({
    mutationFn: () =>
      apiClient.createBotRoutine(
        room.teamId,
        {
          botId: botId || defaultBotId,
          chatId: room.id,
          name: name.trim(),
          prompt: prompt.trim(),
          triggerKind,
          ...(triggerKind === 'cron'
            ? { cronExpression: cronExpression.trim(), timezone: timezone.trim() || 'Asia/Shanghai' }
            : { eventType }),
          executionMode,
          enabled: true,
        },
        { idempotencyKey: createIdempotencyKey() },
      ),
    onSuccess: async () => {
      setCreating(false)
      setName('')
      setPrompt('')
      showToast('自动化任务已创建', 'success')
      await invalidate()
    },
  })

  const toggle = useMutation({
    mutationFn: ({ routine, enabled }: { routine: BotRoutine; enabled: boolean }) =>
      apiClient.toggleBotRoutine(routine.id, { enabled }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async (_res, { enabled }) => {
      showToast(enabled ? '已启用自动化任务' : '已暂停自动化任务', 'success')
      await invalidate()
    },
  })

  const runNow = useMutation({
    mutationFn: (routineId: string) =>
      apiClient.runBotRoutineNow(routineId, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async () => {
      showToast('已触发自动化任务执行', 'success')
      await Promise.all([invalidate(), syncBotChatRowsDelta(client, room.id)])
    },
  })

  const remove = useMutation({
    mutationFn: (routineId: string) =>
      apiClient.removeBotRoutine(routineId, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async () => {
      showToast('自动化任务已删除', 'success')
      await invalidate()
    },
  })

  const canCreate = Boolean(
    (botId || defaultBotId) &&
    name.trim() &&
    prompt.trim() &&
    (triggerKind === 'event' || cronExpression.trim()) &&
    !create.isPending,
  )

  return (
    <aside
      className="chat-settings-panel work-task-panel conversation-settings-panel"
      aria-label="自动化任务"
      onKeyDownCapture={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
        ) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="row">
        <h3>自动化任务</h3>
        <span className="spacer" />
        {!readOnly && bots.length > 0 && !room.archivedAt && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={creating}
            onClick={() => setCreating((value) => !value)}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {creating ? '取消' : '新建'}
          </Button>
        )}
        <Button
          unstyled
          type="button"
          ref={closeRef}
          variant="ghost"
          size="icon"
          className="icon-btn"
          aria-label="关闭自动化任务面板"
          onClick={onClose}
        >
          <ConversationIcon name="close" />
        </Button>
      </div>

      {creating && !readOnly && (
        <form
          className="chat-routine-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (canCreate) create.mutate()
          }}
        >
          {bots.length > 1 && (
            <label className="field" htmlFor={`${formId}-bot`}>
              <span>执行智能体</span>
              <Select id={`${formId}-bot`} value={botId} onChange={(event) => setBotId(event.target.value)}>
                {bots.map((member) => (
                  <option key={member.memberId} value={member.memberId}>
                    {member.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label className="field" htmlFor={`${formId}-name`}>
            <span>任务名称</span>
            <Input
              id={`${formId}-name`}
              required
              maxLength={100}
              placeholder="例如：每日缺陷巡检"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="field" htmlFor={`${formId}-trigger`}>
            <span>触发方式</span>
            <Select
              id={`${formId}-trigger`}
              value={triggerKind}
              onChange={(event) => setTriggerKind(event.target.value === 'event' ? 'event' : 'cron')}
            >
              <option value="cron">Cron 定时</option>
              <option value="event">DevOps 平台事件</option>
            </Select>
          </label>
          {triggerKind === 'cron' ? (
            <>
              <label className="field" htmlFor={`${formId}-cron`}>
                <span>Cron 表达式（5 段）</span>
                <Input
                  id={`${formId}-cron`}
                  required
                  maxLength={80}
                  placeholder="0 9 * * 1-5"
                  value={cronExpression}
                  onChange={(event) => setCronExpression(event.target.value)}
                />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {CRON_PRESETS.map((preset) => (
                  <Button
                    key={preset.value}
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setCronExpression(preset.value)}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
              <label className="field" htmlFor={`${formId}-tz`}>
                <span>时区</span>
                <Input
                  id={`${formId}-tz`}
                  maxLength={64}
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                />
              </label>
            </>
          ) : (
            <label className="field" htmlFor={`${formId}-event`}>
              <span>监听事件</span>
              <Select
                id={`${formId}-event`}
                value={eventType}
                onChange={(event) => {
                  const value = event.target.value as EventKey
                  if (BOT_ROUTINE_EVENTS.some((item) => item.key === value)) setEventType(value)
                }}
              >
                {BOT_ROUTINE_EVENTS.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label className="field" htmlFor={`${formId}-mode`}>
            <span>执行模式</span>
            <Select
              id={`${formId}-mode`}
              value={executionMode}
              onChange={(event) => setExecutionMode(event.target.value === 'alongside' ? 'alongside' : 'in_chat')}
            >
              <option value="in_chat">写入当前会话（共享上下文）</option>
              <option value="alongside">后台独立运行（不污染当前上下文）</option>
            </Select>
          </label>
          <label className="field" htmlFor={`${formId}-prompt`}>
            <span>任务提示词</span>
            <Textarea
              id={`${formId}-prompt`}
              required
              rows={3}
              maxLength={8000}
              placeholder="例如：汇总昨天新建的高优先级 Bug 与待测试需求，输出简报。"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          {create.isError && (
            <p role="alert" className="field-error">
              {describeRequestError(create.error).description}
            </p>
          )}
          <div className="row justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setCreating(false)}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={!canCreate}>
              {create.isPending ? '创建中…' : '创建任务'}
            </Button>
          </div>
        </form>
      )}

      {list.isPending && <CompactListSkeleton rows={3} bordered label="自动化任务加载中" />}
      {list.isError && (
        <PageError
          title="自动化任务加载失败"
          error={list.error}
          retrying={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      )}
      {list.isSuccess && items.length === 0 && !creating && (
        <EmptyState
          icon={<Clock />}
          title="暂无自动化任务"
          description="可配置定时巡检或流水线/Bug 事件触发，也可以直接在聊天中让智能体帮你创建。"
        />
      )}
      {items.length > 0 && (
        <ul className="chat-routine-list" aria-label="当前会话的自动化任务">
          {items.map((routine) => (
            <li key={routine.id} className="chat-routine-item">
              <div className="row gap-2">
                {routine.triggerKind === 'event' ? (
                  <Zap className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                ) : (
                  <Clock className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                )}
                <strong className="min-w-0 flex-1 truncate">{routine.name}</strong>
                {!readOnly && (
                  <Switch
                    aria-label={routine.enabled ? `暂停 ${routine.name}` : `启用 ${routine.name}`}
                    checked={routine.enabled}
                    disabled={toggle.isPending}
                    onCheckedChange={(checked) => toggle.mutate({ routine, enabled: checked })}
                  />
                )}
              </div>
              <p className="small muted wrap-break-word">{routine.prompt}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">
                  {routine.triggerKind === 'event'
                    ? botRoutineEventLabel(routine.eventType)
                    : `${routine.cronExpression ?? ''} (${routine.timezone})`}
                </Badge>
                <Badge variant="secondary">{routine.executionMode === 'alongside' ? '独立运行' : '会话内'}</Badge>
                {routine.lastStatus && <span className="small quiet">上次：{routine.lastStatus}</span>}
              </div>
              {routine.nextRunAt && routine.enabled && (
                <p className="small quiet">下次计划：{formatDateTime(routine.nextRunAt)}</p>
              )}
              {!readOnly && (
                <div className="row justify-end gap-1 pt-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={runNow.isPending || remove.isPending}
                    onClick={() => runNow.mutate(routine.id)}
                  >
                    <Play className="size-3" aria-hidden="true" />
                    立即执行
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        aria-label={`删除自动化任务 ${routine.name}`}
                        disabled={remove.isPending}
                      >
                        <Trash2 className="size-3" aria-hidden="true" />
                        删除
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>删除自动化任务「{routine.name}」？</AlertDialogTitle>
                        <AlertDialogDescription>删除后将不再按计划或事件自动触发，且不可恢复。</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                          className={buttonVariants({ variant: 'destructive' })}
                          onClick={() => remove.mutate(routine.id)}
                        >
                          确认删除
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {(toggle.error || runNow.error || remove.error) && (
        <p role="alert" className="field-error">
          {describeRequestError(toggle.error ?? runNow.error ?? remove.error).description}
        </p>
      )}
    </aside>
  )
}
