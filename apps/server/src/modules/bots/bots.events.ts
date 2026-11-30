import { and, eq, isNull, or } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { teamMember } from '../identity/identity.tables.ts'
import { botChat, botRoutine } from './bots.chat.tables.ts'
import type { BotRoutineEventType } from './bots.routines.schema.ts'
import { enqueueBotRun } from './bots.run-queue.repository.ts'
import { snapshotBotSkills } from './bots.skills.ts'
import { bot } from './bots.tables.ts'

export interface BotPlatformEvent {
  teamId: string
  projectId: string
  eventType: BotRoutineEventType
  summary: string
  payload: Record<string, unknown>
}

/**
 * 广播 DevOps 平台业务事件，为所有匹配且启用的事件型 Routine 异步入队执行。
 * @param db 平台数据库连接。
 * @param event 平台事件类型、归属团队/项目与摘要负载。
 * @returns 已成功入队的运行 ID 列表。
 * @remarks 事件触发异常不会中断上游需求、缺陷或流水线主业务。
 */
export async function emitBotPlatformEvent(db: Database, event: BotPlatformEvent): Promise<string[]> {
  try {
    const matched = await db
      .select({ routine: botRoutine })
      .from(botRoutine)
      .innerJoin(
        bot,
        and(
          eq(bot.id, botRoutine.bot_id),
          eq(bot.team_id, event.teamId),
          eq(bot.status, 'enabled'),
          isNull(bot.deleted_at),
        ),
      )
      .innerJoin(
        botChat,
        and(
          eq(botChat.id, botRoutine.chat_id),
          eq(botChat.team_id, event.teamId),
          isNull(botChat.archived_at),
          isNull(botChat.deleted_at),
        ),
      )
      .innerJoin(
        teamMember,
        and(
          eq(teamMember.team_id, event.teamId),
          eq(teamMember.user_id, botRoutine.created_by),
          eq(teamMember.status, 'active'),
        ),
      )
      .where(
        and(
          eq(botRoutine.team_id, event.teamId),
          eq(botRoutine.enabled, true),
          eq(botRoutine.trigger_kind, 'event'),
          eq(botRoutine.event_type, event.eventType),
          or(isNull(botRoutine.event_project_id), eq(botRoutine.event_project_id, event.projectId)),
        ),
      )
      .limit(20)

    if (matched.length === 0) return []

    const runIds: string[] = []
    await db.transaction(async (tx) => {
      for (const { routine } of matched) {
        const skillVersions = await snapshotBotSkills(tx, routine.team_id, routine.bot_id)
        const run = await enqueueBotRun(tx, {
          teamId: routine.team_id,
          chatId: routine.chat_id,
          botId: routine.bot_id,
          triggerUserId: routine.created_by,
          routineId: routine.id,
          runMode: routine.execution_mode === 'alongside' ? 'routine_alongside' : 'routine_in_chat',
          configSnapshot: {
            skillVersions,
            routineName: routine.name,
            routinePrompt: routine.prompt,
            triggerKind: 'event',
            eventType: event.eventType,
            eventSummary: event.summary,
            eventPayload: event.payload,
          },
        })
        runIds.push(run.id)
      }
    })
    return runIds
  } catch {
    return []
  }
}
