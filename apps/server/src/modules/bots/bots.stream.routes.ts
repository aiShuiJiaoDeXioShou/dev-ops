import { and, asc, eq, gt } from 'drizzle-orm'
import { Type } from 'typebox'
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import type { Database } from '../../platform/database/client.ts'
import { requireActor } from '../identity/identity.actor.ts'
import { requireTeamMember } from '../identity/identity.session.ts'
import { listAccessibleChatIds, requireBotChat } from './bots.chat.access.ts'
import { hydrateChatRowViews } from './bots.chat.rows.ts'
import { botChatRow } from './bots.chat.tables.ts'
import type { BotStreamEvent, BotStreamHub } from './bots.stream.ts'

const uuid = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })

const streamParams = Type.Object({ teamId: uuid })
const streamQuery = Type.Object(
  {
    chatId: Type.Optional(uuid),
    afterUpdatedSeq: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
)

/**
 * 注册团队级单连接 SSE 实时流接口（已登记的响应信封显式例外）。
 * @param app Fastify 实例，挂载在 `/api/v1`。
 * @param options 数据库与进程级 PG LISTEN 总线。
 * @remarks 认证与权限失败仍在 hijacked 前抛出 ApiError，由全局错误处理器返回 HTTP 200 + 统一 JSON 信封；
 * 鉴权成功后切换为 `text/event-stream` 推送行更新、运行状态、审批变化与会话列表变更。
 */
export const botStreamRoutes: FastifyPluginAsyncTypebox<{ db: Database; streamHub: BotStreamHub }> = async (
  app,
  { db, streamHub },
) => {
  app.get(
    '/teams/:teamId/bot-stream',
    {
      schema: {
        summary: '订阅团队 Bot 实时事件流（SSE）',
        description:
          '已登记的 SSE 流式协议例外：鉴权成功后返回 text/event-stream，失败仍返回 HTTP 200 + 统一 JSON 信封。',
        params: streamParams,
        querystring: streamQuery,
      },
    },
    async (request, reply) => {
      const actor = await requireActor(request)
      const { teamId } = request.params
      await requireTeamMember(db, actor.id, teamId)
      if (request.query.chatId) {
        const chat = await requireBotChat(db, actor, request.query.chatId)
        if (chat.team_id !== teamId) throw new Error('会话不属于当前团队')
      }

      let accessibleChatIds = await listAccessibleChatIds(db, teamId, actor.id)

      reply.hijack()
      const res = reply.raw
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })

      let closed = false
      const writeEvent = (event: string, data: unknown) => {
        if (closed || res.writableEnded || res.destroyed) return
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      writeEvent('ready', { teamId, chatId: request.query.chatId ?? null })

      // 支持断线重连后立即补拉缺失的记录行增量
      if (request.query.chatId && request.query.afterUpdatedSeq !== undefined) {
        const missed = await db
          .select()
          .from(botChatRow)
          .where(
            and(
              eq(botChatRow.team_id, teamId),
              eq(botChatRow.chat_id, request.query.chatId),
              gt(botChatRow.updated_seq, request.query.afterUpdatedSeq),
            ),
          )
          .orderBy(asc(botChatRow.updated_seq), asc(botChatRow.seq))
          .limit(200)
        if (missed.length > 0) {
          const views = await hydrateChatRowViews(db, teamId, missed)
          for (const view of views) writeEvent('row', view)
        }
      }

      const handleEvent = async (event: BotStreamEvent) => {
        if (closed) return
        if (event.type === 'chat') {
          // 成员加入新群聊或新建 DM 时刷新可见会话集合
          accessibleChatIds = await listAccessibleChatIds(db, teamId, actor.id)
          if (accessibleChatIds.has(event.chatId)) {
            writeEvent('chat', { chatId: event.chatId })
          }
          return
        }
        if (!accessibleChatIds.has(event.chatId)) return
        if (request.query.chatId && event.chatId !== request.query.chatId && event.type === 'row') {
          // 当前连接聚焦某一会话时，非当前会话只推轻量的 chat 列表刷新提示
          writeEvent('chat', { chatId: event.chatId })
          return
        }
        if (event.type === 'row' && event.rowId) {
          const [row] = await db
            .select()
            .from(botChatRow)
            .where(and(eq(botChatRow.id, event.rowId), eq(botChatRow.team_id, teamId)))
          if (!row) return
          const [view] = await hydrateChatRowViews(db, teamId, [row])
          if (view) writeEvent('row', view)
          return
        }
        writeEvent(event.type, event)
      }

      const unsubscribe = streamHub.subscribe(teamId, (event) => {
        void handleEvent(event).catch(() => {
          // 单条推送异常不中断长连接，前端可在重连或切换会话时通过 afterUpdatedSeq 补拉。
        })
      })

      const keepalive = setInterval(() => {
        if (!closed && !res.writableEnded && !res.destroyed) {
          res.write(': keepalive\n\n')
        }
      }, 15_000)

      const cleanup = () => {
        if (closed) return
        closed = true
        clearInterval(keepalive)
        unsubscribe()
      }

      request.raw.once('close', cleanup)
      request.raw.once('error', cleanup)
    },
  )
}
