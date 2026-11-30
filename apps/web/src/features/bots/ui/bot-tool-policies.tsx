import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ShieldCheck, Trash2 } from 'lucide-react'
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
import { CompactListSkeleton } from '@/shared/ui/page-skeleton'
import { useToast } from '@/shared/ui/toast'
import { botToolPoliciesQueryOptions, botToolPolicyQueryKey } from '../api/queries'

/**
 * 展示并管理智能体已记住的「始终允许」写工具放行策略。
 * @param props 智能体标识、名称及是否具备修改权限。
 * @returns 覆盖加载、错误重试、空态、只读及二次确认撤销的策略列表。
 */
export function BotToolPolicies({ botId, botName, canWrite }: { botId: string; botName: string; canWrite: boolean }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const query = useQuery(botToolPoliciesQueryOptions(botId))
  const remove = useMutation({
    mutationFn: (toolName: string) =>
      apiClient.removeBotToolPolicy(botId, { toolName }, { idempotencyKey: createIdempotencyKey() }),
    onSuccess: async (_result, toolName) => {
      await queryClient.invalidateQueries({ queryKey: [...botToolPolicyQueryKey, botId] })
      showToast(`已撤销 ${toolName} 的自动放行规则`, 'success')
    },
  })

  const items = query.data?.data.items ?? []

  return (
    <div className="grid gap-2">
      {query.isPending && <CompactListSkeleton rows={2} label="放行策略加载中" />}
      {query.isError && (
        <div className="grid gap-2">
          <p role="alert" className="field-error">
            {describeRequestError(query.error).description}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
            重试加载策略
          </Button>
        </div>
      )}
      {query.isSuccess && items.length === 0 && (
        <p className="small quiet">尚未保存始终允许的写工具规则。审批卡片中选择「始终允许」后会出现在这里。</p>
      )}
      {items.length > 0 && (
        <ul className="grid gap-1.5" aria-label={`${botName}的写工具自动放行策略`}>
          {items.map((policy) => (
            <li
              key={policy.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-border px-2.5 py-1.5 text-xs"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ShieldCheck className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                <code className="truncate font-mono text-foreground">{policy.toolName}</code>
              </span>
              {canWrite && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={`撤销 ${policy.toolName} 的自动放行规则`}
                      disabled={remove.isPending}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      撤销
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>撤销自动放行规则？</AlertDialogTitle>
                      <AlertDialogDescription>
                        撤销后，{botName} 下次调用「{policy.toolName}」将重新在会话中弹出审批卡片。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>取消</AlertDialogCancel>
                      <AlertDialogAction
                        className={buttonVariants({ variant: 'destructive' })}
                        onClick={() => remove.mutate(policy.toolName)}
                      >
                        确认撤销
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && (
        <p role="alert" className="field-error">
          {describeRequestError(remove.error).description}
        </p>
      )}
    </div>
  )
}
