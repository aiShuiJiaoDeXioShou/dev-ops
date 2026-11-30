import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { approvalsQueryKey, chatDetailQueryKey, chatsQueryKey, routinesQueryKey, syncBotChatRowsDelta } from './queries'

interface StreamNotification {
  type?: string
  teamId?: string
  chatId?: string
}

function parseStreamPayload(raw: string): StreamNotification | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    return {
      type: typeof record.type === 'string' ? record.type : undefined,
      teamId: typeof record.teamId === 'string' ? record.teamId : undefined,
      chatId: typeof record.chatId === 'string' ? record.chatId : undefined,
    }
  } catch {
    return null
  }
}

/**
 * 订阅当前团队的单连接 SSE 实时流，并在收到 row / run / approval / chat 事件时增量同步缓存。
 * 断线自动重连并在页面重新可见时执行一次增量补齐；在无 EventSource 的测试环境中安全降级。
 * @param teamId 当前团队标识。
 * @param activeChatId 当前打开的会话标识（可选）。
 */
export function useBotStream(teamId: string, activeChatId?: string) {
  const client = useQueryClient()
  const activeChatRef = useRef(activeChatId)
  activeChatRef.current = activeChatId

  useEffect(() => {
    if (!teamId || typeof EventSource === 'undefined') return

    let rowSyncTimer: ReturnType<typeof setTimeout> | null = null
    let metaSyncTimer: ReturnType<typeof setTimeout> | null = null
    let pendingRowChats = new Set<string>()
    let pendingMeta = false

    const flushRowSync = () => {
      rowSyncTimer = null
      const targets = [...pendingRowChats]
      pendingRowChats = new Set()
      for (const chatId of targets) {
        void syncBotChatRowsDelta(client, chatId).catch(() => undefined)
      }
    }

    const flushMetaSync = () => {
      metaSyncTimer = null
      if (!pendingMeta) return
      pendingMeta = false
      void client.invalidateQueries({ queryKey: [...chatsQueryKey, teamId] })
      void client.invalidateQueries({ queryKey: [...approvalsQueryKey, teamId] })
      void client.invalidateQueries({ queryKey: [...routinesQueryKey, teamId] })
      const currentChatId = activeChatRef.current
      if (currentChatId) {
        void client.invalidateQueries({ queryKey: [...chatDetailQueryKey, currentChatId] })
      }
    }

    const scheduleRowSync = (chatId?: string) => {
      const target = chatId ?? activeChatRef.current
      if (!target || target !== activeChatRef.current) return
      pendingRowChats.add(target)
      if (!rowSyncTimer) rowSyncTimer = setTimeout(flushRowSync, 80)
    }

    const scheduleMetaSync = () => {
      pendingMeta = true
      if (!metaSyncTimer) metaSyncTimer = setTimeout(flushMetaSync, 200)
    }

    const url = `/api/v1/teams/${encodeURIComponent(teamId)}/bot-stream`
    const source = new EventSource(url, { withCredentials: true })

    const onRow = (event: MessageEvent<string>) => {
      const data = parseStreamPayload(event.data)
      scheduleRowSync(data?.chatId)
      scheduleMetaSync()
    }
    const onRun = (event: MessageEvent<string>) => {
      const data = parseStreamPayload(event.data)
      scheduleRowSync(data?.chatId)
      scheduleMetaSync()
    }
    const onApproval = (event: MessageEvent<string>) => {
      const data = parseStreamPayload(event.data)
      scheduleRowSync(data?.chatId)
      scheduleMetaSync()
    }
    const onChat = () => {
      scheduleMetaSync()
    }
    const onReady = () => {
      scheduleRowSync(activeChatRef.current)
      scheduleMetaSync()
    }

    source.addEventListener('row', onRow as EventListener)
    source.addEventListener('run', onRun as EventListener)
    source.addEventListener('approval', onApproval as EventListener)
    source.addEventListener('chat', onChat as EventListener)
    source.addEventListener('ready', onReady as EventListener)

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        scheduleRowSync(activeChatRef.current)
        scheduleMetaSync()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (rowSyncTimer) clearTimeout(rowSyncTimer)
      if (metaSyncTimer) clearTimeout(metaSyncTimer)
      source.close()
    }
  }, [client, teamId])
}
