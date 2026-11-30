import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { readOptionalIdempotencyKey } from '../../platform/http/idempotency.ts'
import { success } from '../../platform/http/response.ts'
import { requireActor } from '../identity/identity.actor.ts'
import type { IdentityAuth } from '../identity/identity.auth.ts'
import {
  activityPageResponseSchema,
  commentBodySchema,
  commentPageResponseSchema,
  commentResponseSchema,
  createWorkItemBodySchema,
  linkWorkItemBodySchema,
  optionalReasonBodySchema,
  pageQuerySchema,
  projectWorkItemParamsSchema,
  reviewWorkItemBodySchema,
  startWorkItemBodySchema,
  submitVerificationBodySchema,
  submitVerificationResponseSchema,
  unlinkWorkItemBodySchema,
  updateWorkItemBodySchema,
  workItemLinkParamsSchema,
  workItemListQuerySchema,
  workItemListResponseSchema,
  workItemParamsSchema,
  workItemResponseSchema,
} from './work-items.schema.ts'
import type { WorkItemsService } from './work-items.service.ts'

/** 统一事项列表、详情、状态流转、验证提交、验收评审、关联与评论活动路由。 */
export const workItemRoutes: FastifyPluginAsyncTypebox<{
  auth: IdentityAuth
  service: WorkItemsService
}> = async (app, options) => {
  app.get(
    '/projects/:projectId/work-items',
    {
      schema: {
        summary: '读取项目事项列表与计数',
        params: projectWorkItemParamsSchema,
        querystring: workItemListQuerySchema,
        response: { 200: workItemListResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.listWorkItems(user, request.params.projectId, request.query), request.id)
    },
  )

  app.post(
    '/projects/:projectId/work-items',
    {
      schema: {
        summary: '创建项目事项',
        params: projectWorkItemParamsSchema,
        body: createWorkItemBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.createWorkItem(user, request.params.projectId, request.body), request.id)
    },
  )

  app.get(
    '/work-items/:workItemId',
    {
      schema: {
        summary: '读取事项详情',
        params: workItemParamsSchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.getWorkItem(user, request.params.workItemId), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/update',
    {
      schema: {
        summary: '更新事项基本信息、清单与附件',
        params: workItemParamsSchema,
        body: updateWorkItemBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.updateWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/start',
    {
      schema: {
        summary: '开始处理事项',
        params: workItemParamsSchema,
        body: startWorkItemBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.startWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/submit',
    {
      // 幂等记录与验证记录写入共用业务事务，失败时允许以原键重试。
      config: { idempotency: false },
      schema: {
        summary: '提交改动摘要、真实代码记录与测试截图并进入待验收',
        params: workItemParamsSchema,
        body: submitVerificationBodySchema,
        response: { 200: submitVerificationResponseSchema },
      },
    },
    async (request) => {
      const idempotencyKey = readOptionalIdempotencyKey(request.headers['idempotency-key'])
      const user = await requireActor(request)
      return success(
        await options.service.submitVerification(user, request.params.workItemId, { ...request.body, idempotencyKey }),
        request.id,
      )
    },
  )

  app.post(
    '/work-items/:workItemId/review',
    {
      schema: {
        summary: '验收通过或打回修改',
        params: workItemParamsSchema,
        body: reviewWorkItemBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.reviewWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/reopen',
    {
      schema: {
        summary: '重新打开事项继续处理',
        params: workItemParamsSchema,
        body: optionalReasonBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.reopenWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/cancel',
    {
      schema: {
        summary: '取消事项',
        params: workItemParamsSchema,
        body: optionalReasonBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.cancelWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/restore',
    {
      schema: {
        summary: '恢复已取消事项',
        params: workItemParamsSchema,
        body: optionalReasonBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.restoreWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/links',
    {
      schema: {
        summary: '关联同项目其他事项',
        params: workItemParamsSchema,
        body: linkWorkItemBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(await options.service.linkWorkItem(user, request.params.workItemId, request.body), request.id)
    },
  )

  app.post(
    '/work-items/:workItemId/links/:targetItemId/remove',
    {
      schema: {
        summary: '解除事项关联',
        params: workItemLinkParamsSchema,
        body: unlinkWorkItemBodySchema,
        response: { 200: workItemResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(
        await options.service.unlinkWorkItem(
          user,
          request.params.workItemId,
          request.params.targetItemId,
          request.body,
        ),
        request.id,
      )
    },
  )

  app.get(
    '/work-items/:workItemId/comments',
    {
      schema: {
        summary: '读取事项评论分页',
        params: workItemParamsSchema,
        querystring: pageQuerySchema,
        response: { 200: commentPageResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(
        await options.service.listComments(
          user,
          request.params.workItemId,
          request.query.page ?? 1,
          request.query.pageSize ?? 20,
        ),
        request.id,
      )
    },
  )

  app.post(
    '/work-items/:workItemId/comments',
    {
      schema: {
        summary: '发表事项评论',
        params: workItemParamsSchema,
        body: commentBodySchema,
        response: { 200: commentResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(
        await options.service.addComment(user, request.params.workItemId, request.body.bodyMarkdown),
        request.id,
      )
    },
  )

  app.get(
    '/work-items/:workItemId/activities',
    {
      schema: {
        summary: '读取事项活动分页',
        params: workItemParamsSchema,
        querystring: pageQuerySchema,
        response: { 200: activityPageResponseSchema },
      },
    },
    async (request) => {
      const user = await requireActor(request)
      return success(
        await options.service.listActivities(
          user,
          request.params.workItemId,
          request.query.page ?? 1,
          request.query.pageSize ?? 20,
        ),
        request.id,
      )
    },
  )
}
