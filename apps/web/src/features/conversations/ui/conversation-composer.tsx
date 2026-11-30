import { useLayoutEffect, useRef, useState } from 'react'
import { Paperclip } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAttachmentPolicy } from '@/features/attachments/api/queries'
import { describeAttachmentError } from '@/features/attachments/lib/errors'
import { doneAttachmentIds, hasUnfinishedAttachments } from '@/features/attachments/lib/pending'
import type { PendingAttachment } from '@/features/attachments/model/types'
import { AttachmentField } from '@/features/attachments/ui/attachment-field'
import { apiClient } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/controls/button'
import { Textarea } from '@/shared/ui/controls/textarea'
import type { BotChatDetail } from '../api/queries'
import { ConversationIcon } from './conversation-icon'
import './conversation-content.css'

type Candidate = { id: string; kind: 'bot' | 'skill' | 'template'; name: string; token: string }

function asSkillCandidate(skill: BotChatDetail['skillCandidates'][number]): Candidate {
  return { id: skill.id, name: skill.name, token: `skill:${skill.identifier}`, kind: 'skill' }
}

function mentionAt(text: string, caret: number) {
  const prefix = text.slice(0, caret)
  const command = /^\/([^\s/]*)$/u.exec(prefix)
  if (command) return { query: command[1] ?? '', start: 0, symbol: '/' }
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(prefix)
  return match ? { query: match[1] ?? '', start: match.index + match[0].indexOf('@'), symbol: '@' } : undefined
}

type StoredDraft = { text: string; requestId?: string; attachments?: PendingAttachment[] }

function mentionsIn(text: string, candidates: Candidate[]) {
  const ordered = candidates.slice().sort((left, right) => right.token.length - left.token.length)
  return [...text.matchAll(/(?:^|\s)@(?=\S)/gu)].map((match) => {
    const value = text.slice(match.index + match[0].length)
    return ordered.find(
      ({ token }) => value.startsWith(token) && /^(?:$|[\s,.!?;:，。！？；：、])/u.test(value.slice(token.length)),
    )
  })
}

/**
 * 会话输入区：支持文本、拖拽/粘贴附件、@ 指定群内 Bot、/ 选择提示模板与技能，以及前台运行的停止按钮。
 * 等待写操作审批期间始终保持可输入和可发送，确保非阻塞对话体验。
 * @param props 当前会话详情、只读标记、可停止的前台运行标识及发送成功回调。
 * @returns 会话输入表单或只读/已归档提示条。
 */
export function ConversationComposer({
  room,
  readOnly,
  runningId,
  isStopping,
  onStop,
  initialSkillId,
  onSent,
}: {
  room: BotChatDetail
  readOnly: boolean
  runningId?: string
  isStopping: boolean
  onStop: (runId: string) => void
  initialSkillId?: string
  onSent: () => void
}) {
  const defaultBotId = room.botId ?? room.members.find(({ memberKind }) => memberKind === 'bot')?.memberId
  const initialReference = room.skillCandidates.find(
    ({ id, botIds }) => id === initialSkillId && !!defaultBotId && botIds.includes(defaultBotId),
  )
  const client = useQueryClient()
  const draftKey = ['bot-chat-draft', room.teamId, room.id]
  const cachedDraft = client.getQueryData<StoredDraft>(draftKey)
  const [draft, setDraft] = useState(() => {
    const prefix = initialReference ? `/skill:${initialReference.identifier} ` : ''
    const cached = cachedDraft?.text ?? ''
    return prefix && !cached.includes(prefix) ? prefix + cached : cached
  })
  const [attachments, setAttachments] = useState(() => cachedDraft?.attachments ?? [])
  const picker = useRef<HTMLInputElement>(null)
  const addFiles = useRef<((files: File[]) => void) | null>(null)
  const attachmentPolicy = useAttachmentPolicy(!readOnly && !room.archivedAt)
  const [caret, setCaret] = useState(draft.length)
  const [hideMentions, setHideMentions] = useState(false)
  const [candidateIndex, setCandidateIndex] = useState(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const nextCaret = useRef<number | null>(null)
  const requestId = useRef(cachedDraft?.text === draft ? cachedDraft?.requestId : undefined)
  const attachmentIds = doneAttachmentIds(attachments)
  const hasDraftContent = !!draft.trim() || attachments.length > 0
  const mention = hideMentions ? undefined : mentionAt(draft, caret)

  const botCandidates: Candidate[] = room.members
    .filter(({ memberKind, botAvailability }) => memberKind === 'bot' && botAvailability !== 'disabled')
    .map(({ memberId, name }) => ({ id: memberId, kind: 'bot', name, token: name }))

  const templateName = draft.match(/^\/([a-z0-9-]+)/u)?.[1]
  const templates = useQuery({
    queryKey: ['bot-prompt-templates', room.teamId, templateName ?? ''],
    queryFn: ({ signal }) => apiClient.listBotPromptTemplates(room.teamId, { query: templateName }, { signal }),
    enabled: !readOnly && !room.archivedAt && draft.startsWith('/'),
  })
  const templateCandidates: Candidate[] = (templates.data?.data.items ?? []).map(({ id, name, description }) => ({
    id,
    kind: 'template',
    token: name,
    name: description,
  }))
  const chosenTemplate = templateCandidates.find(({ token }) => token === templateName)
  const mentioned = mentionsIn(draft, botCandidates)
  const selectedBots = [...new Set(mentioned.flatMap((item) => (item?.kind === 'bot' ? [item.id] : [])))]
  const targetBotId = selectedBots[0] ?? defaultBotId
  const skillCandidates = room.skillCandidates
    .filter(({ botIds }) => !!targetBotId && botIds.includes(targetBotId))
    .map(asSkillCandidate)

  const candidates = mention
    ? (mention.symbol === '/' ? [...templateCandidates, ...skillCandidates] : botCandidates)
        .filter(({ name, token }) => `${name} ${token}`.toLowerCase().includes(mention.query.toLowerCase()))
        .slice(0, 12)
    : []
  const activeCandidate = candidates[Math.min(candidateIndex, candidates.length - 1)]
  const activeSkillIds = skillCandidates
    .filter(({ token }) => draft.split(/\s+/u).includes(`/${token}`))
    .map(({ id }) => id)

  const send = useMutation({
    mutationFn: async () => {
      const id = requestId.current ?? crypto.randomUUID()
      requestId.current = id
      client.setQueryData<StoredDraft>(draftKey, {
        text: draft,
        requestId: id,
        attachments: attachments.filter(({ status }) => status === 'done'),
      })
      await apiClient.sendBotChatMessage(
        room.id,
        {
          text: draft,
          clientRequestId: id,
          ...(attachmentIds.length ? { attachmentIds } : {}),
          ...(selectedBots.length ? { mentionBotIds: selectedBots } : {}),
          ...(chosenTemplate ? { promptTemplateId: chosenTemplate.id } : {}),
          ...(activeSkillIds.length ? { mentionSkillIds: activeSkillIds } : {}),
        },
        { idempotencyKey: id },
      )
    },
    onSuccess: () => {
      setDraft('')
      setCaret(0)
      setAttachments([])
      client.setQueryData<StoredDraft>(draftKey, () => ({ text: '', attachments: [] }))
      requestId.current = undefined
      onSent()
      input.current?.focus()
    },
  })

  useLayoutEffect(() => {
    const position = nextCaret.current
    if (position === null) return
    input.current?.setSelectionRange(position, position)
    nextCaret.current = null
  }, [draft])

  const change = (value: string, position: number) => {
    setDraft(value)
    client.setQueryData<StoredDraft>(draftKey, (current) => ({ text: value, attachments: current?.attachments }))
    setCaret(position)
    setHideMentions(false)
    setCandidateIndex(0)
    requestId.current = undefined
    if (send.isError) send.reset()
  }

  const changeAttachments = (next: PendingAttachment[]) => {
    setAttachments(next)
    client.setQueryData<StoredDraft>(draftKey, (current) => ({
      text: current?.text ?? draft,
      attachments: next.filter(({ status }) => status === 'done'),
    }))
    requestId.current = undefined
    if (send.isError) send.reset()
  }

  const replace = (value: string, position: number) => {
    nextCaret.current = position
    change(value, position)
    input.current?.focus()
  }

  const insert = (candidate: Candidate) => {
    if (!mention) return
    const start = `${draft.slice(0, mention.start)}${mention.symbol}${candidate.token} `
    replace(start + draft.slice(caret), start.length)
  }

  const cannotSend =
    !hasDraftContent ||
    send.isPending ||
    hasUnfinishedAttachments(attachments) ||
    (draft.startsWith('/') && templates.isPending)

  const submit = () => {
    if (mention && activeCandidate) {
      insert(activeCandidate)
      return
    }
    if (cannotSend) return
    send.mutate()
  }

  if (readOnly) {
    return <div className="dsh-readonly-note">当前角色为只读权限，仅可查看会话记录。</div>
  }
  if (room.archivedAt) {
    return <div className="dsh-readonly-note">该群聊已归档，如需继续对话请在右侧设置中取消归档。</div>
  }

  return (
    <form
      className={cn('dsh-composer conversation-composer', runningId && 'is-generating')}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={(event) => {
        if (!send.isPending && event.dataTransfer.files.length) {
          event.preventDefault()
          addFiles.current?.(Array.from(event.dataTransfer.files))
        }
      }}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      {mention && (
        <div
          className="mention-results"
          role="group"
          aria-label={mention.symbol === '/' ? '模板与技能候选' : '智能体候选'}
        >
          {mention.symbol === '/' && templates.isError && (
            <Button type="button" variant="ghost" size="sm" onClick={() => void templates.refetch()}>
              模板加载失败，重试
            </Button>
          )}
          {candidates.length === 0 && !(mention.symbol === '/' && templates.isError) && (
            <p className="mention-choice small muted" role="status">
              {mention.symbol === '/' && templates.isPending
                ? '正在加载提示模板…'
                : mention.symbol === '/'
                  ? '没有匹配的模板或技能'
                  : '没有匹配的智能体'}
            </p>
          )}
          {candidates.map((candidate) => (
            <Button
              unstyled
              key={`${candidate.kind}:${candidate.id}`}
              type="button"
              variant="ghost"
              className={cn('mention-choice', candidate === activeCandidate && 'is-highlighted')}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => insert(candidate)}
            >
              {mention.symbol}
              {candidate.token}
              <small>
                {candidate.kind === 'bot'
                  ? '智能体'
                  : candidate.kind === 'skill'
                    ? `技能 · ${candidate.name}`
                    : candidate.name}
              </small>
            </Button>
          ))}
        </div>
      )}
      <div>
        <AttachmentField
          conversationId={room.id}
          label="待发送附件"
          value={attachments}
          onChange={changeAttachments}
          pickerRef={picker}
          addFilesRef={addFiles}
          isSubmitting={send.isPending}
        />
      </div>
      <Textarea
        ref={input}
        rows={2}
        className="dsh-composer-input min-h-15 resize-none! rounded-none border-0 bg-transparent p-0 text-base shadow-none focus-visible:ring-0"
        maxLength={32000}
        aria-label="协作消息"
        placeholder={
          room.kind === 'group'
            ? `发消息给 ${room.name}，输入 @ 指定智能体，或 / 引用模板与技能`
            : `发消息给 ${room.name}，输入 / 引用模板与技能`
        }
        value={draft}
        onPaste={(event) => {
          if (send.isPending) return
          const clipboard = event.clipboardData
          const files = clipboard.files.length
            ? Array.from(clipboard.files)
            : Array.from(clipboard.items).flatMap((item) => {
                const file = item.kind === 'file' ? item.getAsFile() : null
                return file ? [file] : []
              })
          const images = files.filter(({ type }) => type.startsWith('image/'))
          if (!images.length) return
          if (!event.clipboardData.getData('text/plain')) event.preventDefault()
          addFiles.current?.(images)
        }}
        readOnly={send.isPending}
        onChange={(event) => change(event.target.value, event.target.selectionStart)}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape' && mention) {
            event.preventDefault()
            event.stopPropagation()
            setHideMentions(true)
            return
          }
          if (event.key === 'Escape' && runningId && !isStopping) {
            event.preventDefault()
            onStop(runningId)
            return
          }
          if (mention && candidates.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            const current = Math.min(candidateIndex, candidates.length - 1)
            setCandidateIndex((current + (event.key === 'ArrowDown' ? 1 : candidates.length - 1)) % candidates.length)
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            submit()
          }
        }}
      />
      {initialSkillId && !initialReference && (
        <p className="dsh-composer-notice">当前会话的默认智能体未配置这项技能。</p>
      )}
      {send.isError && (
        <p className="field-error" role="alert">
          {describeAttachmentError(send.error)}
        </p>
      )}
      <div className="dsh-composer-bar">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="上传附件"
          disabled={send.isPending || attachmentPolicy.isPending}
          onClick={() => {
            if (attachmentPolicy.isError) void attachmentPolicy.refetch()
            else picker.current?.click()
          }}
        >
          <Paperclip aria-hidden="true" />
        </Button>
        {room.kind === 'group' && (
          <span className="dsh-composer-hint is-required">智能体查询结果对群聊全体成员可见。</span>
        )}
        <span className="spacer" />
        {runningId && (
          <Button
            unstyled
            type="button"
            className="dsh-send dsh-stop"
            size="icon"
            aria-label={isStopping ? '正在停止' : '停止生成'}
            disabled={isStopping}
            onClick={() => onStop(runningId)}
          >
            <ConversationIcon name="stop" />
          </Button>
        )}
        {(!runningId || hasDraftContent) && (
          <Button unstyled type="submit" className="dsh-send" size="icon" aria-label="发送消息" disabled={cannotSend}>
            <ConversationIcon name="send" />
          </Button>
        )}
      </div>
    </form>
  )
}
