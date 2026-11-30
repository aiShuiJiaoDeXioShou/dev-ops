import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/controls/button'
import type { BotChatRow } from '../api/queries'
import { ChatRowItem } from './chat-row-item'

const FOLLOW_DISTANCE_PX = 80

/**
 * 渲染单源时间线记录流，支持顶部向上翻页（保持滚动位置）与靠近底部时的流式自动跟随。
 * @param props 会话元信息、记录行、历史加载状态、所属团队与只读标记。
 * @returns 独立滚动的会话记录容器。
 */
export function ChatMessages({
  teamId,
  chatId,
  roomName,
  showSpeakers,
  intro,
  avatar,
  rows,
  hasEarlier,
  loadingEarlier,
  loadEarlier,
  readOnly,
}: {
  teamId: string
  chatId: string
  roomName: string
  showSpeakers: boolean
  intro?: string
  avatar: ReactNode
  rows: BotChatRow[]
  hasEarlier: boolean
  loadingEarlier: boolean
  loadEarlier: () => void
  readOnly: boolean
}) {
  const scrollBox = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const historyOffset = useRef<number | null>(null)
  const last = rows.at(-1)
  const lastId = last?.id
  const lastUpdatedSeq = last?.updatedSeq
  const isEmpty = rows.length === 0 && !hasEarlier

  useLayoutEffect(() => {
    const box = scrollBox.current
    if (!box) return
    if (historyOffset.current !== null && !loadingEarlier) {
      box.scrollTop = box.scrollHeight - historyOffset.current
      historyOffset.current = null
      return
    }
    if (follow.current && lastId !== undefined) {
      box.scrollTop = box.scrollHeight
    }
  }, [rows.length, lastId, lastUpdatedSeq, loadingEarlier])

  useLayoutEffect(() => {
    const box = scrollBox.current
    if (!box) return
    const observer = new ResizeObserver(() => {
      if (follow.current && historyOffset.current === null) {
        box.scrollTop = box.scrollHeight
      }
    })
    observer.observe(box)
    if (transcript.current) observer.observe(transcript.current)
    return () => observer.disconnect()
  }, [isEmpty])

  return (
    <div
      className={cn('dsh-chat-scroll', isEmpty && 'is-empty')}
      ref={scrollBox}
      onScroll={(event) => {
        const box = event.currentTarget
        if (!box.clientHeight) return
        follow.current = box.scrollHeight - box.clientHeight - box.scrollTop <= FOLLOW_DISTANCE_PX
      }}
    >
      {hasEarlier && (
        <div className="row justify-center pb-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loadingEarlier}
            onClick={() => {
              const box = scrollBox.current
              if (box) historyOffset.current = box.scrollHeight - box.scrollTop
              loadEarlier()
            }}
          >
            {loadingEarlier ? '正在加载…' : '加载更早记录'}
          </Button>
        </div>
      )}
      {rows.length === 0 ? (
        <div className="dsh-hero">
          <span className="dsh-hero-avatar">{avatar}</span>
          <h1>{roomName}</h1>
          {intro && <p>{intro}</p>}
          <p className="small quiet">发送消息开始对话，支持调用平台能力域、审批确认、后台子任务与自动化任务。</p>
        </div>
      ) : (
        <div className="dsh-messages" ref={transcript}>
          {rows.map((row) => (
            <ChatRowItem
              key={row.id}
              row={row}
              teamId={teamId}
              chatId={chatId}
              showSpeaker={showSpeakers}
              readOnly={readOnly}
            />
          ))}
        </div>
      )}
    </div>
  )
}
