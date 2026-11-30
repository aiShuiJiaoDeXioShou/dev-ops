import { EventEmitter } from 'node:events'
import type { PoolClient } from 'pg'
import { sql } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'

/** PostgreSQL LISTEN/NOTIFY 通道名，供跨进程 SSE 广播会话、运行和审批更新。 */
export const BOT_STREAM_CHANNEL = 'devops_bot_stream'

/** 单条实时流通知负载，控制在 PG NOTIFY 8KB 限制内，仅含元数据或精简增量。 */
export interface BotStreamEvent {
  type: 'row' | 'run' | 'approval' | 'chat'
  teamId: string
  chatId: string
  rowId?: string
  updatedSeq?: number
  runId?: string
  status?: string
  approvalId?: string
}

type SqlExecutor = Pick<Database, 'execute'>

/**
 * 向 PostgreSQL 通道发送轻量通知，触发所有 HTTP 实例上的 SSE 推送。
 * @param db 当前数据库或事务连接；事务提交后订阅方才会收到通知。
 * @param event 实时通知负载。
 * @returns 发送完成。
 */
export async function notifyBotStream(db: SqlExecutor, event: BotStreamEvent): Promise<void> {
  const payload = JSON.stringify(event)
  await db.execute(sql`select pg_notify(${BOT_STREAM_CHANNEL}, ${payload})`)
}

/** 单个 HTTP 进程共享的 PG LISTEN 订阅器，避免每个浏览器连接占用一条数据库连接。 */
export interface BotStreamHub {
  /** 订阅某团队的实时事件，返回取消订阅函数。 */
  subscribe(teamId: string, listener: (event: BotStreamEvent) => void): () => void
  /** 关闭底层 PG 监听连接。 */
  close(): Promise<void>
}

/**
 * 创建基于 PostgreSQL LISTEN 的进程级实时事件总线。
 * @param db 平台数据库连接池。
 * @param log 可选告警日志回调。
 * @returns 订阅与关闭接口；按需惰性建立监听连接，断线后自动重连。
 */
export function createBotStreamHub(
  db: Database,
  log?: (message: string, context?: Record<string, unknown>) => void,
): BotStreamHub {
  const emitter = new EventEmitter()
  emitter.setMaxListeners(1000)
  let closed = false
  let subscriberCount = 0
  let reconnectTimer: NodeJS.Timeout | null = null
  let listenClient: PoolClient | null = null
  let connecting: Promise<void> | null = null

  function parsePayload(raw: string | undefined): BotStreamEvent | null {
    if (!raw) return null
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return null
      const obj = parsed as Record<string, unknown>
      if (
        (obj.type === 'row' || obj.type === 'run' || obj.type === 'approval' || obj.type === 'chat') &&
        typeof obj.teamId === 'string' &&
        typeof obj.chatId === 'string'
      ) {
        return {
          type: obj.type,
          teamId: obj.teamId,
          chatId: obj.chatId,
          ...(typeof obj.rowId === 'string' ? { rowId: obj.rowId } : {}),
          ...(typeof obj.updatedSeq === 'number' ? { updatedSeq: obj.updatedSeq } : {}),
          ...(typeof obj.runId === 'string' ? { runId: obj.runId } : {}),
          ...(typeof obj.status === 'string' ? { status: obj.status } : {}),
          ...(typeof obj.approvalId === 'string' ? { approvalId: obj.approvalId } : {}),
        }
      }
      return null
    } catch {
      return null
    }
  }

  function scheduleReconnect() {
    if (closed || subscriberCount <= 0 || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void ensureConnected()
    }, 2_000)
  }

  function releaseClient(destroy: boolean) {
    const client = listenClient
    listenClient = null
    if (!client) return
    client.removeAllListeners('notification')
    client.removeAllListeners('error')
    client.removeAllListeners('end')
    client.release(destroy)
  }

  async function ensureConnected(): Promise<void> {
    if (closed || subscriberCount <= 0 || listenClient) return
    connecting ??= (async () => {
      try {
        const client = await db.$client.connect()
        if (closed || subscriberCount <= 0) {
          client.release()
          return
        }
        client.on('notification', (msg) => {
          if (msg.channel !== BOT_STREAM_CHANNEL) return
          const event = parsePayload(msg.payload)
          if (event) emitter.emit(event.teamId, event)
        })
        client.on('error', (error) => {
          log?.('Bot SSE PG 监听连接异常，准备重连', {
            error: error instanceof Error ? error.message : '未知错误',
          })
          releaseClient(true)
          scheduleReconnect()
        })
        client.on('end', () => {
          releaseClient(true)
          scheduleReconnect()
        })
        await client.query(`LISTEN ${BOT_STREAM_CHANNEL}`)
        listenClient = client
      } catch (error) {
        log?.('Bot SSE 建立 PG 监听失败，稍后重试', {
          error: error instanceof Error ? error.message : '未知错误',
        })
        scheduleReconnect()
      } finally {
        connecting = null
      }
    })()
    await connecting
  }

  return {
    subscribe(teamId, listener) {
      subscriberCount += 1
      emitter.on(teamId, listener)
      void ensureConnected()
      return () => {
        emitter.off(teamId, listener)
        subscriberCount = Math.max(0, subscriberCount - 1)
        if (subscriberCount === 0) {
          if (reconnectTimer) {
            clearTimeout(reconnectTimer)
            reconnectTimer = null
          }
          releaseClient(false)
        }
      }
    },
    async close() {
      closed = true
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      emitter.removeAllListeners()
      subscriberCount = 0
      releaseClient(true)
    },
  }
}
