import { useEffect, useRef, useState } from 'react'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Brain, Cpu, Layers, MessageSquare, Pencil, Shield, Trash2, User, Wrench, X } from 'lucide-react'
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
import { Skeleton } from '@/shared/ui/controls/skeleton'
import { DetailSheetSkeleton } from '@/shared/ui/page-skeleton'
import { EmptyState, PageError } from '@/shared/ui/page-state'
import { Tag } from '@/shared/ui/tag'
import { useToast } from '@/shared/ui/toast'
import { useOpenDirectConversation } from '@/features/conversations/api/open-direct'
import { skillListQueryOptions } from '@/features/knowledge/api/queries'
import { botDetailQueryOptions, botQueryKey } from '../api/queries'
import { botApprovalModeLabel, botDomainLabel, botThinkingLabel } from '../model/domains'
import { BotAvatar } from './bot-avatar'
import { BotForm } from './bot-form'
import { BotModelForm } from './bot-model-form'
import { BotStatus } from './bot-status'
import { BotToolPolicies } from './bot-tool-policies'

interface BotDetailProps {
  botId: string
  teamId: string
  userId: string
  canEdit: boolean
  canBindModel: boolean
  onClose: () => void
}

/**
 * 在智能体详情侧栏查看配置、绑定模型、能力域、自动放行规则、启停、删除或打开长期私聊。
 * @param props 智能体与团队标识、当前用户、编辑和绑定权限及关闭回调。
 * @returns 具有加载、失败、重试与只读状态的详情侧栏；关闭后归还打开入口的焦点。
 */
export function BotDetail({ botId, teamId, userId, canEdit, canBindModel, onClose }: BotDetailProps) {
  const query = useQuery(botDetailQueryOptions(botId))
  const bot = query.data?.data
  const [editing, setEditing] = useState(false)
  const [bindingModel, setBindingModel] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const detailRef = useRef<HTMLElement>(null)
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const openConversation = useOpenDirectConversation(teamId)
  const skillQuery = useQuery({
    ...skillListQueryOptions(teamId, { pageSize: 100 }),
    enabled: Boolean(bot?.skillIds.length),
  })
  const enabledSkills = skillQuery.data?.data.items.filter((skill) => bot?.skillIds.includes(skill.id)) ?? []
  useEffect(() => {
    const opener = document.activeElement
    closeRef.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  const toggle = useMutation({
    mutationFn: () => {
      if (!bot) throw new Error('智能体配置尚未加载')
      return apiClient.setBotEnabled(
        bot.id,
        bot.status === 'disabled',
        { configVersion: bot.configVersion },
        { idempotencyKey: createIdempotencyKey() },
      )
    },
    onSuccess: async ({ data }) => {
      await queryClient.invalidateQueries({ queryKey: botQueryKey })
      showToast(data.status === 'enabled' ? '智能体已启用' : '智能体已停用', 'success')
    },
  })

  const remove = useMutation({
    mutationFn: () => {
      if (!bot) throw new Error('智能体配置尚未加载')
      return apiClient.removeBot(
        bot.id,
        { configVersion: bot.configVersion },
        { idempotencyKey: createIdempotencyKey() },
      )
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: botQueryKey })
      showToast('智能体已删除', 'success')
      onClose()
    },
  })

  const actionError = toggle.error ?? remove.error

  return (
    <aside
      ref={detailRef}
      className="details agent-details min-h-0 bg-background"
      aria-label="智能体详情"
      onKeyDown={(event) => {
        if (event.defaultPrevented || !detailRef.current?.contains(event.target instanceof Node ? event.target : null))
          return
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <div className="detail-top h-16">
        <h2>智能体详情</h2>
        <span className="spacer" />
        <Button
          ref={closeRef}
          type="button"
          className="icon-btn"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭智能体详情"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {query.isPending && (
        <div className="detail-scroll">
          <DetailSheetSkeleton propertyRows={4} label="智能体详情加载中" />
        </div>
      )}
      {!query.isPending && !bot && (
        <div className="detail-scroll">
          <PageError title="智能体配置加载失败" error={query.error} onRetry={() => void query.refetch()} />
        </div>
      )}
      {bot && bot.teamId !== teamId && (
        <div className="detail-scroll">
          <EmptyState title="该智能体不在当前团队" description="切换到智能体所属团队后查看。" />
        </div>
      )}
      {bot?.teamId === teamId && (
        <>
          <div className="agent-profile">
            <BotAvatar avatarKey={bot.avatarKey} botId={bot.id} large />
            <div className="min-w-0">
              <h2 className="wrap-break-word">{bot.name}</h2>
              <p className="wrap-break-word">{bot.responsibility}</p>
            </div>
            <span className="spacer" />
            <BotStatus value={bot.availability} />
          </div>
          <div className="detail-scroll">
            {bot.instructions && (
              <p className="agent-purpose whitespace-pre-wrap wrap-break-word">{bot.instructions}</p>
            )}
            <dl className="properties">
              <dt>
                <User className="icon fill-none stroke-current stroke-2" aria-hidden="true" />
                负责人
              </dt>
              <dd>{bot.ownerName ?? '未找到成员'}</dd>
              <dt>
                <Cpu className="icon fill-none stroke-current stroke-2" aria-hidden="true" />
                模型
              </dt>
              <dd>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    {bot.modelId ? (
                      <>
                        <span className="wrap-break-word font-medium">{bot.modelId}</span>
                        {bot.connectionName && <span className="small quiet block">{bot.connectionName}</span>}
                      </>
                    ) : (
                      <span className="quiet">未绑定模型</span>
                    )}
                  </div>
                  {canBindModel && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => setBindingModel(true)}
                    >
                      绑定模型
                    </Button>
                  )}
                </div>
              </dd>
              <dt>
                <Brain className="icon fill-none stroke-current stroke-2" aria-hidden="true" />
                推理深度
              </dt>
              <dd>{botThinkingLabel(bot.thinkingLevel)}</dd>
              <dt>
                <Shield className="icon fill-none stroke-current stroke-2" aria-hidden="true" />
                写操作审批
              </dt>
              <dd>{botApprovalModeLabel(bot.approvalMode)}</dd>
              <dt>
                <Wrench className="icon fill-none stroke-current stroke-2" aria-hidden="true" />
                平台能力域
              </dt>
              <dd>
                {bot.enabledDomains.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {bot.enabledDomains.map((domain) => (
                      <Tag key={domain}>{botDomainLabel(domain)}</Tag>
                    ))}
                  </div>
                ) : (
                  <span className="quiet">未启用任何平台工具</span>
                )}
              </dd>
            </dl>
            <div className="agent-section">
              <h3>
                可用 Skills <span className="counter">{bot.skillIds.length}</span>
              </h3>
              <div className="agent-skills">
                {bot.skillIds.length === 0 && <p className="quiet small">尚未配置技能</p>}
                {skillQuery.isFetching && bot.skillIds.length > 0 && (
                  <div className="flex flex-wrap gap-2" role="status" aria-busy="true" aria-label="技能加载中">
                    <Skeleton width={72} height={24} borderRadius="var(--radius-full)" />
                    <Skeleton width={88} height={24} borderRadius="var(--radius-full)" />
                  </div>
                )}
                {skillQuery.isError && (
                  <Button variant="outline" type="button" onClick={() => void skillQuery.refetch()}>
                    重试加载技能
                  </Button>
                )}
                {enabledSkills.map((skill) => (
                  <div key={skill.id} className="row py-2 small">
                    <Layers className="icon fill-none stroke-current stroke-2" aria-hidden="true" />
                    <span>{skill.name}</span>
                    {!skill.enabled && <span className="quiet">已停用</span>}
                  </div>
                ))}
              </div>
            </div>
            <div className="agent-section">
              <h3>写工具自动放行规则</h3>
              <BotToolPolicies botId={bot.id} botName={bot.name} canWrite={canEdit} />
            </div>
          </div>
          {actionError && (
            <p role="alert" className="mx-5 text-sm text-destructive">
              {describeRequestError(actionError).description}
            </p>
          )}
          {canEdit && (
            <div className="agent-detail-actions">
              <Button
                type="button"
                className="btn"
                disabled={openConversation.isPending || remove.isPending}
                onClick={() =>
                  openConversation.mutate(botId, {
                    onError: (error) => showToast(describeRequestError(error).description, 'error'),
                  })
                }
              >
                <MessageSquare className="size-4" aria-hidden="true" />
                {openConversation.isPending ? '正在打开…' : '打开私聊'}
              </Button>
              <Button
                type="button"
                className="btn"
                variant="outline"
                disabled={toggle.isPending || remove.isPending}
                onClick={() => setEditing(true)}
              >
                <Pencil className="size-4" aria-hidden="true" />
                编辑配置
              </Button>
              {bot.status === 'enabled' ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      className="btn"
                      variant="outline"
                      disabled={toggle.isPending || remove.isPending}
                    >
                      停用智能体
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>停用 {bot.name}？</AlertDialogTitle>
                      <AlertDialogDescription>
                        已排队的运行与待审批请求会被取消，正在执行的运行会收到停止请求，历史聊天记录会保留。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>取消</AlertDialogCancel>
                      <AlertDialogAction
                        className={buttonVariants({ variant: 'destructive' })}
                        onClick={() => toggle.mutate()}
                      >
                        确认停用
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : (
                <Button
                  type="button"
                  className="btn"
                  variant="outline"
                  disabled={toggle.isPending || remove.isPending}
                  onClick={() => toggle.mutate()}
                >
                  启用智能体
                </Button>
              )}
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    className="btn"
                    variant="ghost"
                    disabled={toggle.isPending || remove.isPending}
                    aria-label={`删除智能体 ${bot.name}`}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                    删除
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>删除智能体「{bot.name}」？</AlertDialogTitle>
                    <AlertDialogDescription>
                      删除后该智能体将从列表中移除、停止运行并暂停关联自动化任务，名称会立即释放可再次创建，历史记录仍按审计保留。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction
                      className={buttonVariants({ variant: 'destructive' })}
                      onClick={() => remove.mutate()}
                    >
                      确认删除
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          )}
          {bindingModel && <BotModelForm bot={bot} onClose={() => setBindingModel(false)} />}
          {editing && <BotForm teamId={teamId} defaultOwnerId={userId} bot={bot} onClose={() => setEditing(false)} />}
        </>
      )}
    </aside>
  )
}
