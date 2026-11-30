import { useId, useState, type ReactNode } from 'react'
import { createIdempotencyKey } from '@dev-ops/api-client'
import { useMutation } from '@tanstack/react-query'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/controls/button'
import { Checkbox } from '@/shared/ui/controls/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFormBody,
  DialogFormFooter,
  DialogFormHeader,
  DialogTitle,
} from '@/shared/ui/controls/dialog'
import { FormField } from '@/shared/ui/controls/form-field'
import { Input } from '@/shared/ui/controls/input'
import { Textarea } from '@/shared/ui/controls/textarea'
import { TooltipProvider } from '@/shared/ui/controls/tooltip'
import { CompactListSkeleton } from '@/shared/ui/page-skeleton'
import { PageError } from '@/shared/ui/page-state'
import { UserAvatar } from '@/shared/ui/user-avatar'
import { useGroupMemberChoices } from '../api/group-members'
import type { BotChatDetail } from '../api/queries'
import { ConversationBotOption } from './conversation-bot-option'
import './new-group-dialog.css'

function toggleSelection(state: string[], id: string, selected: boolean) {
  return selected ? [...state, id] : state.filter((item) => item !== id)
}

function GroupMemberOption({
  name,
  avatar,
  checked,
  disabled,
  onSelect,
}: {
  name: string
  avatar: ReactNode
  checked: boolean
  disabled: boolean
  onSelect: (selected: boolean) => void
}) {
  const nameId = useId()
  return (
    <label
      className={cn(
        'form-inline-label min-h-14 min-w-0 cursor-pointer rounded-lg px-3 py-2 hover:bg-muted/70',
        checked && 'bg-muted',
        disabled && 'cursor-default',
      )}
    >
      <span className="shrink-0">{avatar}</span>
      <span id={nameId} className="min-w-0 flex-1 text-sm leading-5 font-medium wrap-anywhere">
        {name}
      </span>
      <Checkbox
        aria-labelledby={nameId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onSelect(value === true)}
      />
    </label>
  )
}

const memberList = 'min-w-0 divide-y divide-border rounded-xl border border-border'
const memberLegend = 'mb-2 text-sm font-medium text-foreground'

/**
 * 创建多成员多智能体群聊；可指定未 @ 点名时的默认响应智能体与群聊协作说明。
 * @param props 当前团队与用户标识，以及关闭和创建完成回调。
 * @returns 含群名、协作说明、智能体与可选团队成员的表单，提交失败时保留选择。
 */
export function NewGroupDialog({
  teamId,
  userId,
  onClose,
  onCreated,
}: {
  teamId: string
  userId: string
  onClose: () => void
  onCreated: (room: BotChatDetail) => void
}) {
  const nameId = useId()
  const instructionsId = useId()
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [selectedBots, setSelectedBots] = useState<string[]>([])
  const [selectedUsers, setSelectedUsers] = useState<string[]>([])
  const [selectedDefaultBot, setSelectedDefaultBot] = useState('')
  const choices = useGroupMemberChoices(teamId)
  const otherMembers = choices.users.filter((member) => member.userId !== userId)
  const availableDefaultBots = choices.bots.filter(
    (bot) => selectedBots.includes(bot.id) && bot.availability === 'available',
  )
  const defaultBotId = availableDefaultBots.some(({ id }) => id === selectedDefaultBot)
    ? selectedDefaultBot
    : (availableDefaultBots[0]?.id ?? selectedBots[0] ?? '')
  const create = useMutation({
    mutationFn: () =>
      apiClient.createBotGroup(
        teamId,
        {
          name: name.trim(),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          botIds: selectedBots,
          ...(defaultBotId ? { defaultBotId } : {}),
          memberUserIds: selectedUsers,
        },
        { idempotencyKey: createIdempotencyKey() },
      ),
    onSuccess: ({ data }) => onCreated(data),
  })
  const canCreate = Boolean(
    name.trim() && selectedBots.length > 0 && !choices.pending && !choices.error && !create.isPending,
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !create.isPending) onClose()
      }}
    >
      <DialogContent layout="form" className="dialog-w-md new-group-dialog" showCloseButton={!create.isPending}>
        <DialogFormHeader>
          <DialogTitle>新建群聊</DialogTitle>
          <DialogDescription>可邀请多位团队成员和智能体协作；未 @ 点名时由默认智能体响应。</DialogDescription>
        </DialogFormHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            if (canCreate) create.mutate()
          }}
        >
          <DialogFormBody className="space-y-5 sm:py-5">
            <FormField label="群聊名称" htmlFor={nameId}>
              <Input
                id={nameId}
                autoFocus
                required
                maxLength={100}
                placeholder="例如：版本发布协同群"
                value={name}
                disabled={create.isPending}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>
            <FormField label="群聊协作说明（选填）" htmlFor={instructionsId}>
              <Textarea
                id={instructionsId}
                maxLength={4000}
                rows={3}
                placeholder="描述群聊目标、关注的项目范围或协作约定"
                value={instructions}
                disabled={create.isPending}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </FormField>
            {choices.pending && <CompactListSkeleton rows={4} leading="avatar" bordered label="可选成员加载中" />}
            {choices.error && <PageError title="成员加载失败" error={choices.error} onRetry={choices.retry} />}
            {!choices.pending && !choices.error && (
              <>
                <fieldset className="min-w-0">
                  <legend className={memberLegend}>智能体（至少选择 1 位）</legend>
                  {choices.bots.length === 0 ? (
                    <p className="text-xs text-muted-foreground">在能力页创建智能体后，即可添加到群聊。</p>
                  ) : (
                    <TooltipProvider delayDuration={250}>
                      <ul role="list" className="conversation-bot-options">
                        {choices.bots.map((bot) => (
                          <ConversationBotOption
                            key={bot.id}
                            bot={bot}
                            disabled={create.isPending}
                            selection={{
                              checked: selectedBots.includes(bot.id),
                              isLeader: bot.id === defaultBotId,
                              onSetLeader: () => setSelectedDefaultBot(bot.id),
                            }}
                            onSelect={() =>
                              setSelectedBots((value) => toggleSelection(value, bot.id, !value.includes(bot.id)))
                            }
                          />
                        ))}
                      </ul>
                    </TooltipProvider>
                  )}
                  {choices.more && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="mt-2 min-h-11"
                      disabled={choices.loadingMore || create.isPending}
                      onClick={choices.loadMore}
                    >
                      {choices.loadingMore ? '正在加载…' : '加载更多智能体'}
                    </Button>
                  )}
                </fieldset>
                <fieldset className="min-w-0">
                  <legend className={memberLegend}>
                    团队成员 <span className="ml-1.5 text-xs font-normal text-muted-foreground">选填</span>
                  </legend>
                  {otherMembers.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无其他团队成员可添加。</p>
                  ) : (
                    <ul role="list" className={memberList}>
                      {otherMembers.map((member) => (
                        <li key={member.userId} className="p-1">
                          <GroupMemberOption
                            name={member.name}
                            avatar={
                              <UserAvatar
                                name={member.name}
                                image={member.image}
                                toneSeed={member.userId}
                                className="size-10 text-sm"
                              />
                            }
                            checked={selectedUsers.includes(member.userId)}
                            disabled={create.isPending}
                            onSelect={(checked) =>
                              setSelectedUsers((value) => toggleSelection(value, member.userId, checked))
                            }
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </fieldset>
              </>
            )}
            {create.isError && (
              <p className="field-error" role="alert">
                {describeRequestError(create.error).description}
              </p>
            )}
          </DialogFormBody>
          <DialogFormFooter className="py-3">
            <Button
              type="button"
              variant="outline"
              className="min-h-11 px-4"
              onClick={onClose}
              disabled={create.isPending}
            >
              取消
            </Button>
            <Button type="submit" className="min-h-11 px-4" disabled={!canCreate}>
              {create.isPending ? '创建中…' : '创建群聊'}
            </Button>
          </DialogFormFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
