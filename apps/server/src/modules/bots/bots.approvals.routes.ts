import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { success } from '../../platform/http/response.ts'
import { requireActor } from '../identity/identity.actor.ts'
import {
  botApprovalListQuery,
  botApprovalListResponse,
  botApprovalParams,
  botApprovalResponse,
  botApprovalTeamParams,
  botPolicyParams,
  botToolPolicyListResponse,
  botToolPolicyRemoveResponse,
  decideBotApprovalBody,
  removeBotToolPolicyBody,
} from './bots.approvals.schema.ts'
import type { BotApprovalsService } from './bots.approvals.service.ts'

/**
 * 注册非阻塞审批队列与 Bot 工具级自动放行策略路由。
 * @param app HTTP 应用实例。
 * @param options 审批服务依赖。
 * @returns 注册完成。
 */
export const botApprovalsRoutes: FastifyPluginAsyncTypebox<{ service: BotApprovalsService }> = async (
  app,
  { service },
) => {
  app.get(
    '/teams/:teamId/bot-approvals',
    {
      schema: {
        summary: '列出当前成员可见的 Bot 工具审批记录',
        params: botApprovalTeamParams,
        querystring: botApprovalListQuery,
        response: { 200: botApprovalListResponse },
      },
    },
    async (request) =>
      success(await service.list(await requireActor(request), request.params.teamId, request.query), request.id),
  )

  app.post(
    '/bot-approvals/:approvalId/decide',
    {
      schema: {
        summary: '审批或拒绝 Bot 写操作（单次允许 / 始终允许 / 拒绝）',
        params: botApprovalParams,
        body: decideBotApprovalBody,
        response: { 200: botApprovalResponse },
      },
    },
    async (request) =>
      success(await service.decide(await requireActor(request), request.params.approvalId, request.body), request.id),
  )

  app.get(
    '/bots/:botId/tool-policies',
    {
      schema: {
        summary: '查看 Bot 已保存的工具自动放行策略',
        params: botPolicyParams,
        response: { 200: botToolPolicyListResponse },
      },
    },
    async (request) =>
      success(await service.listPolicies(await requireActor(request), request.params.botId), request.id),
  )

  app.post(
    '/bots/:botId/tool-policies/remove',
    {
      schema: {
        summary: '移除 Bot 某条工具自动放行策略',
        params: botPolicyParams,
        body: removeBotToolPolicyBody,
        response: { 200: botToolPolicyRemoveResponse },
      },
    },
    async (request) =>
      success(
        await service.removePolicy(await requireActor(request), request.params.botId, request.body.toolName),
        request.id,
      ),
  )
}
