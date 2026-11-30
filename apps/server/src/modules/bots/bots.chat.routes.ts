import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { success } from '../../platform/http/response.ts'
import { requireActor } from '../identity/identity.actor.ts'
import {
  botChatDetailResponse,
  botChatListQuery,
  botChatListResponse,
  botChatParams,
  botChatRemoveResponse,
  botChatRowsQuery,
  botChatRowsResponse,
  botChatTeamParams,
  botRunParams,
  chatMemberChangeBody,
  createGroupChatBody,
  newContextResponse,
  openDmChatBody,
  sendChatMessageBody,
  sendChatMessageResponse,
  stopBotRunResponse,
  updateGroupChatBody,
} from './bots.chat.schema.ts'
import type { BotChatsService } from './bots.chat.service.ts'

/**
 * 注册云端 GrokBot 会话路由（DM/群聊、单一事实源记录行、新上下文分割线、归档/软删除与停止运行）。
 * @param app HTTP 应用实例。
 * @param options 会话服务依赖。
 * @returns 注册完成，严格遵循 GET/POST 与统一信封规范。
 */
export const botChatsRoutes: FastifyPluginAsyncTypebox<{ service: BotChatsService }> = async (app, { service }) => {
  app.get(
    '/teams/:teamId/bot-chats',
    {
      schema: {
        summary: '列出当前成员可见的 Bot 私聊与群聊',
        params: botChatTeamParams,
        querystring: botChatListQuery,
        response: { 200: botChatListResponse },
      },
    },
    async (request) =>
      success(await service.list(await requireActor(request), request.params.teamId, request.query), request.id),
  )

  app.post(
    '/teams/:teamId/bot-chats/dm',
    {
      schema: {
        summary: '获取或创建与指定 Bot 的唯一私聊',
        params: botChatTeamParams,
        body: openDmChatBody,
        response: { 200: botChatDetailResponse },
      },
    },
    async (request) =>
      success(await service.openDm(await requireActor(request), request.params.teamId, request.body.botId), request.id),
  )

  app.post(
    '/teams/:teamId/bot-chats/group',
    {
      schema: {
        summary: '创建多成员多 Bot 群聊',
        params: botChatTeamParams,
        body: createGroupChatBody,
        response: { 200: botChatDetailResponse },
      },
    },
    async (request) =>
      success(await service.createGroup(await requireActor(request), request.params.teamId, request.body), request.id),
  )

  app.get(
    '/bot-chats/:chatId',
    {
      schema: {
        summary: '查看会话详情、成员与运行状态',
        params: botChatParams,
        response: { 200: botChatDetailResponse },
      },
    },
    async (request) => success(await service.get(await requireActor(request), request.params.chatId), request.id),
  )

  app.post(
    '/bot-chats/:chatId/update',
    {
      schema: {
        summary: '更新群聊名称、说明或默认负责人 Bot',
        params: botChatParams,
        body: updateGroupChatBody,
        response: { 200: botChatDetailResponse },
      },
    },
    async (request) =>
      success(await service.updateGroup(await requireActor(request), request.params.chatId, request.body), request.id),
  )

  app.post(
    '/bot-chats/:chatId/members/add',
    {
      schema: {
        summary: '向群聊添加成员或 Bot',
        params: botChatParams,
        body: chatMemberChangeBody,
        response: { 200: botChatDetailResponse },
      },
    },
    async (request) =>
      success(await service.addMember(await requireActor(request), request.params.chatId, request.body), request.id),
  )

  app.post(
    '/bot-chats/:chatId/members/remove',
    {
      schema: {
        summary: '从群聊移出成员或 Bot',
        params: botChatParams,
        body: chatMemberChangeBody,
        response: { 200: botChatDetailResponse },
      },
    },
    async (request) =>
      success(await service.removeMember(await requireActor(request), request.params.chatId, request.body), request.id),
  )

  app.post(
    '/bot-chats/:chatId/new-context',
    {
      schema: {
        summary: '开启新上下文并插入分割线（历史仍保留可查阅）',
        params: botChatParams,
        response: { 200: newContextResponse },
      },
    },
    async (request) =>
      success(await service.newContext(await requireActor(request), request.params.chatId), request.id),
  )

  for (const archived of [true, false]) {
    app.post(
      archived ? '/bot-chats/:chatId/archive' : '/bot-chats/:chatId/unarchive',
      {
        schema: {
          summary: archived ? '归档群聊' : '取消归档群聊',
          params: botChatParams,
          response: { 200: botChatDetailResponse },
        },
      },
      async (request) =>
        success(await service.setArchived(await requireActor(request), request.params.chatId, archived), request.id),
    )
  }

  app.post(
    '/bot-chats/:chatId/remove',
    {
      schema: {
        summary: '软删除群聊',
        params: botChatParams,
        response: { 200: botChatRemoveResponse },
      },
    },
    async (request) =>
      success(await service.removeGroup(await requireActor(request), request.params.chatId), request.id),
  )

  app.get(
    '/bot-chats/:chatId/rows',
    {
      schema: {
        summary: '分页或增量读取会话记录行',
        params: botChatParams,
        querystring: botChatRowsQuery,
        response: { 200: botChatRowsResponse },
      },
    },
    async (request) =>
      success(await service.listRows(await requireActor(request), request.params.chatId, request.query), request.id),
  )

  app.post(
    '/bot-chats/:chatId/messages',
    {
      schema: {
        summary: '发送消息并触发 Bot 运行',
        params: botChatParams,
        body: sendChatMessageBody,
        response: { 200: sendChatMessageResponse },
      },
    },
    async (request) =>
      success(await service.sendMessage(await requireActor(request), request.params.chatId, request.body), request.id),
  )

  app.post(
    '/bot-runs/:runId/stop',
    {
      schema: {
        summary: '停止进行中、排队中或等待审批的 Bot 运行',
        params: botRunParams,
        response: { 200: stopBotRunResponse },
      },
    },
    async (request) => success(await service.stopRun(await requireActor(request), request.params.runId), request.id),
  )
}
