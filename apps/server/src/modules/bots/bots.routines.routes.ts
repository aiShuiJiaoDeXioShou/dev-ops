import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { success } from '../../platform/http/response.ts'
import { requireActor } from '../identity/identity.actor.ts'
import {
  botRoutineListQuery,
  botRoutineListResponse,
  botRoutineParams,
  botRoutineRemoveResponse,
  botRoutineResponse,
  botRoutineRunNowResponse,
  botRoutineTeamParams,
  createBotRoutineBody,
  toggleBotRoutineBody,
  updateBotRoutineBody,
} from './bots.routines.schema.ts'
import type { BotRoutinesService } from './bots.routines.service.ts'

/**
 * 注册 Bot 自动化任务（Routine）管理与立即触发路由。
 * @param app HTTP 应用实例。
 * @param options 自动化任务服务依赖。
 * @returns 注册完成。
 */
export const botRoutinesRoutes: FastifyPluginAsyncTypebox<{ service: BotRoutinesService }> = async (
  app,
  { service },
) => {
  app.get(
    '/teams/:teamId/bot-routines',
    {
      schema: {
        summary: '列出可见会话中的 Bot 自动化任务',
        params: botRoutineTeamParams,
        querystring: botRoutineListQuery,
        response: { 200: botRoutineListResponse },
      },
    },
    async (request) =>
      success(await service.list(await requireActor(request), request.params.teamId, request.query), request.id),
  )

  app.post(
    '/teams/:teamId/bot-routines',
    {
      schema: {
        summary: '创建 Bot 自动化任务（Cron 定时或 DevOps 事件触发）',
        params: botRoutineTeamParams,
        body: createBotRoutineBody,
        response: { 200: botRoutineResponse },
      },
    },
    async (request) =>
      success(await service.create(await requireActor(request), request.params.teamId, request.body), request.id),
  )

  app.post(
    '/bot-routines/:routineId/update',
    {
      schema: {
        summary: '更新 Bot 自动化任务',
        params: botRoutineParams,
        body: updateBotRoutineBody,
        response: { 200: botRoutineResponse },
      },
    },
    async (request) =>
      success(await service.update(await requireActor(request), request.params.routineId, request.body), request.id),
  )

  app.post(
    '/bot-routines/:routineId/toggle',
    {
      schema: {
        summary: '启用或暂停 Bot 自动化任务',
        params: botRoutineParams,
        body: toggleBotRoutineBody,
        response: { 200: botRoutineResponse },
      },
    },
    async (request) =>
      success(
        await service.toggle(await requireActor(request), request.params.routineId, request.body.enabled),
        request.id,
      ),
  )

  app.post(
    '/bot-routines/:routineId/run-now',
    {
      schema: {
        summary: '立即执行一次 Bot 自动化任务',
        params: botRoutineParams,
        response: { 200: botRoutineRunNowResponse },
      },
    },
    async (request) => success(await service.runNow(await requireActor(request), request.params.routineId), request.id),
  )

  app.post(
    '/bot-routines/:routineId/remove',
    {
      schema: {
        summary: '删除 Bot 自动化任务',
        params: botRoutineParams,
        response: { 200: botRoutineRemoveResponse },
      },
    },
    async (request) => success(await service.remove(await requireActor(request), request.params.routineId), request.id),
  )
}
