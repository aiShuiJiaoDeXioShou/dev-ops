import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm'
import type { Database } from '../../../platform/database/client.ts'
import { teamMember } from '../../identity/identity.tables.ts'
import { botChat, botRoutine } from '../bots.chat.tables.ts'
import { computeNextCronRun } from '../bots.routines.cron.ts'
import { enqueueBotRun } from '../bots.run-queue.repository.ts'
import { snapshotBotSkills } from '../bots.skills.ts'
import { bot } from '../bots.tables.ts'

/**
 * 扫描并触发所有到期的 Cron 自动化任务（Routine），推进 `next_run_at` 并入队运行。
 * @param db 执行服务数据库。
 * @returns 本周期成功入队的运行 ID 列表。
 */
export async function enqueueDueBotRoutines(db: Database): Promise<string[]> {
  const enqueuedIds: string[] = []

  await db.transaction(async (tx) => {
    const dueRows = await tx
      .select({ routine: botRoutine })
      .from(botRoutine)
      .where(
        and(
          eq(botRoutine.enabled, true),
          eq(botRoutine.trigger_kind, 'cron'),
          lte(botRoutine.next_run_at, sql`clock_timestamp()`),
        ),
      )
      .orderBy(asc(botRoutine.next_run_at))
      .limit(20)
      .for('update', { skipLocked: true })

    for (const { routine } of dueRows) {
      // 无论是否跳过，都先推进下一次触发时间，防止故障任务进入死循环
      let nextRunAt: Date | null = null
      if (routine.cron_expression) {
        try {
          nextRunAt = computeNextCronRun(routine.cron_expression, routine.timezone, new Date())
        } catch {
          nextRunAt = null
        }
      }

      const [activeBot] = await tx
        .select({ id: bot.id })
        .from(bot)
        .where(
          and(
            eq(bot.id, routine.bot_id),
            eq(bot.team_id, routine.team_id),
            eq(bot.status, 'enabled'),
            isNull(bot.deleted_at),
          ),
        )
      const [activeChat] = await tx
        .select({ id: botChat.id })
        .from(botChat)
        .where(
          and(
            eq(botChat.id, routine.chat_id),
            eq(botChat.team_id, routine.team_id),
            isNull(botChat.archived_at),
            isNull(botChat.deleted_at),
          ),
        )
      const [activeCreator] = await tx
        .select({ id: teamMember.id })
        .from(teamMember)
        .where(
          and(
            eq(teamMember.team_id, routine.team_id),
            eq(teamMember.user_id, routine.created_by),
            eq(teamMember.status, 'active'),
          ),
        )

      if (!activeBot || !activeChat || !activeCreator) {
        await tx
          .update(botRoutine)
          .set({
            next_run_at: nextRunAt,
            last_status: 'skipped',
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botRoutine.id, routine.id))
        continue
      }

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
          triggerKind: 'cron',
        },
      })

      await tx
        .update(botRoutine)
        .set({
          next_run_at: nextRunAt,
          last_run_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where(eq(botRoutine.id, routine.id))

      enqueuedIds.push(run.id)
    }
  })

  return enqueuedIds
}
