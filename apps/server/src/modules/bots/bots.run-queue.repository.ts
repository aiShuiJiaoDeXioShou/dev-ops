import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { isBotBudgetExhausted } from './bots.budget-read.ts'
import { botApproval, botChat, botChatRow, botRoutine } from './bots.chat.tables.ts'
import { notifyBotStream } from './bots.stream.ts'
import { botRun } from './bots.tables.ts'
import { addBotDailyUsage } from './bots.usage.repository.ts'

export type BotRunTransaction = Parameters<Parameters<Database['transaction']>[0]>[0]
export type BotRunRecord = typeof botRun.$inferSelect
export type BotRunMode = 'chat' | 'subagent' | 'routine_in_chat' | 'routine_alongside'
export type BotRunStatus = 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'stopped'
export type BotRunFailureKind =
  | 'model_error'
  | 'model_quota'
  | 'timeout'
  | 'turn_limit'
  | 'execution_interrupted'
  | 'model_unavailable'
  | 'tool_error'
  | 'budget_exhausted'
  | 'context_overflow'

export interface BotRunLease {
  id: string
  owner: string
  epoch: number
}

export interface ClaimBotRunLimits {
  global: number
  perTeam: number
  ttlSeconds: number
}

export interface EnqueueBotRunInput {
  teamId: string
  chatId: string
  botId: string
  triggerUserId: string
  triggerRowId?: string | null
  parentRunId?: string | null
  subagentLabel?: string | null
  subagentGoal?: string | null
  routineId?: string | null
  runMode?: BotRunMode
  configSnapshot?: Record<string, unknown>
}

export interface BotRunOutcome {
  status: 'succeeded' | 'failed' | 'stopped'
  failureKind?: BotRunFailureKind
  failureMessage?: string
  resultSummary?: string | null
  turns: number
  usage?: unknown
}

const ACTIVE_RUN_STATUSES = ['queued', 'running', 'waiting_approval'] as const

/**
 * 在事务中入队一次新的 Bot 运行并广播实时流事件。
 * @param tx 业务写事务。
 * @param input 运行归属、触发来源和配置快照。
 * @returns 新建的运行记录。
 */
export async function enqueueBotRun(tx: BotRunTransaction, input: EnqueueBotRunInput): Promise<BotRunRecord> {
  const [inserted] = await tx
    .insert(botRun)
    .values({
      team_id: input.teamId,
      chat_id: input.chatId,
      bot_id: input.botId,
      trigger_user_id: input.triggerUserId,
      trigger_row_id: input.triggerRowId ?? null,
      parent_run_id: input.parentRunId ?? null,
      subagent_label: input.subagentLabel ?? null,
      subagent_goal: input.subagentGoal ?? null,
      routine_id: input.routineId ?? null,
      run_mode: input.runMode ?? 'chat',
      status: 'queued',
      config_snapshot: input.configSnapshot ?? {},
      created_at: sql`clock_timestamp()`,
      updated_at: sql`clock_timestamp()`,
    })
    .returning()
  if (!inserted) throw new Error('未能创建 Bot 运行记录')
  await notifyBotStream(tx, {
    type: 'run',
    teamId: inserted.team_id,
    chatId: inserted.chat_id,
    runId: inserted.id,
    status: inserted.status,
  })
  return inserted
}

/**
 * 领取一条满足团队并发与前台会话并发约束的待执行运行。
 * @param db 执行服务数据库。
 * @param owner 当前执行进程标识。
 * @param limits 全局、团队并发与租约时长。
 * @returns 已成功拿到租约的运行记录；无可执行任务时返回 null。
 */
export async function claimBotRun(
  db: Database,
  owner: string,
  limits: ClaimBotRunLimits,
): Promise<BotRunRecord | null> {
  return db.transaction(async (tx) => {
    const candidates = await tx
      .select()
      .from(botRun)
      .where(eq(botRun.status, 'queued'))
      .orderBy(asc(botRun.created_at), asc(botRun.id))
      .limit(20)
      .for('update', { skipLocked: true })

    for (const candidate of candidates) {
      if (candidate.stop_requested) {
        await tx
          .update(botRun)
          .set({
            status: 'stopped',
            pending_state: null,
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botRun.id, candidate.id))
        await notifyBotStream(tx, {
          type: 'run',
          teamId: candidate.team_id,
          chatId: candidate.chat_id,
          runId: candidate.id,
          status: 'stopped',
        })
        continue
      }

      // 检查团队月度预算是否耗尽
      if (await isBotBudgetExhausted(tx, candidate.team_id)) {
        await tx
          .update(botRun)
          .set({
            status: 'failed',
            failure_kind: 'budget_exhausted',
            failure_message: '当前团队本月 Bot 费用预算已用尽，请联系管理员调整预算。',
            pending_state: null,
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botRun.id, candidate.id))
        await notifyBotStream(tx, {
          type: 'run',
          teamId: candidate.team_id,
          chatId: candidate.chat_id,
          runId: candidate.id,
          status: 'failed',
        })
        continue
      }

      // 检查团队并发上限
      const [{ runningCount = 0 } = {}] = await tx
        .select({ runningCount: sql<number>`count(*)::int` })
        .from(botRun)
        .where(and(eq(botRun.team_id, candidate.team_id), eq(botRun.status, 'running')))
      if (runningCount >= limits.perTeam) continue

      // 前台对话与会话内 Routine 受 (chat_id, bot_id) 并发槽约束；子代理与旁路 Routine 不受阻
      if (candidate.run_mode === 'chat' || candidate.run_mode === 'routine_in_chat') {
        const [foregroundConflict] = await tx
          .select({ id: botRun.id })
          .from(botRun)
          .where(
            and(
              eq(botRun.chat_id, candidate.chat_id),
              eq(botRun.bot_id, candidate.bot_id),
              eq(botRun.status, 'running'),
              inArray(botRun.run_mode, ['chat', 'routine_in_chat']),
            ),
          )
          .limit(1)
        if (foregroundConflict) continue
      }

      const [claimed] = await tx
        .update(botRun)
        .set({
          status: 'running',
          lease_owner: owner,
          lease_until: sql`clock_timestamp() + ${limits.ttlSeconds} * interval '1 second'`,
          lease_epoch: sql`${botRun.lease_epoch} + 1`,
          started_at: sql`coalesce(${botRun.started_at}, clock_timestamp())`,
          updated_at: sql`clock_timestamp()`,
        })
        .where(and(eq(botRun.id, candidate.id), eq(botRun.status, 'queued')))
        .returning()
      if (!claimed) continue

      await notifyBotStream(tx, {
        type: 'run',
        teamId: claimed.team_id,
        chatId: claimed.chat_id,
        runId: claimed.id,
        status: claimed.status,
      })
      return claimed
    }
    return null
  })
}

/**
 * 续租当前运行的租约并检查是否已被请求停止。
 * @param db 执行服务数据库。
 * @param lease 持有的运行租约。
 * @param ttlSeconds 新租约有效期（秒）。
 * @returns 租约是否仍然有效以及停止请求标记。
 */
export async function heartbeatBotRunLease(
  db: Database,
  lease: BotRunLease,
  ttlSeconds: number,
): Promise<{ alive: boolean; stopRequested: boolean }> {
  const [row] = await db
    .update(botRun)
    .set({
      lease_until: sql`clock_timestamp() + ${ttlSeconds} * interval '1 second'`,
      updated_at: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(botRun.id, lease.id),
        eq(botRun.status, 'running'),
        eq(botRun.lease_owner, lease.owner),
        eq(botRun.lease_epoch, lease.epoch),
      ),
    )
    .returning({ stopRequested: botRun.stop_requested })
  if (!row) return { alive: false, stopRequested: true }
  return { alive: true, stopRequested: row.stopRequested }
}

/**
 * 在事务中锁定仍由当前租约持有的运行记录，防止过期执行者继续写库。
 * @param tx 当前事务。
 * @param lease 运行租约。
 * @returns 锁定后的运行记录；租约失效时返回 undefined。
 */
export async function lockBotRunLease(tx: BotRunTransaction, lease: BotRunLease): Promise<BotRunRecord | undefined> {
  const [row] = await tx
    .select()
    .from(botRun)
    .where(
      and(
        eq(botRun.id, lease.id),
        eq(botRun.status, 'running'),
        eq(botRun.lease_owner, lease.owner),
        eq(botRun.lease_epoch, lease.epoch),
      ),
    )
    .for('update')
  return row
}

/**
 * 将运行挂起为 waiting_approval 并释放租约与会话并发槽，让用户可继续正常对话。
 * @param tx 挂起与写入审批卡的同一事务。
 * @param lease 当前运行租约。
 * @param pendingState 供审批决策后恢复续跑的上下文快照。
 * @param turns 当前已完成轮次。
 * @param usage 截至挂起点的累计用量。
 * @returns 是否成功进入等待审批状态。
 */
export async function pauseBotRunForApproval(
  tx: BotRunTransaction,
  lease: BotRunLease,
  pendingState: Record<string, unknown>,
  turns: number,
  usage?: unknown,
): Promise<boolean> {
  const [updated] = await tx
    .update(botRun)
    .set({
      status: 'waiting_approval',
      pending_state: pendingState,
      lease_owner: null,
      lease_until: null,
      turns,
      ...(usage !== undefined ? { usage } : {}),
      updated_at: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(botRun.id, lease.id),
        eq(botRun.status, 'running'),
        eq(botRun.lease_owner, lease.owner),
        eq(botRun.lease_epoch, lease.epoch),
      ),
    )
    .returning({ id: botRun.id, teamId: botRun.team_id, chatId: botRun.chat_id })
  if (!updated) return false
  await notifyBotStream(tx, {
    type: 'run',
    teamId: updated.teamId,
    chatId: updated.chatId,
    runId: updated.id,
    status: 'waiting_approval',
  })
  return true
}

/**
 * 结束当前运行、归集日用量并同步 Routine 最近状态。
 * @param tx 终态写入事务。
 * @param lease 当前持有的租约。
 * @param outcome 终态、失败分类、轮次与用量。
 * @returns 更新后的运行记录；若租约已失效则返回 null。
 */
export async function finishBotRun(
  tx: BotRunTransaction,
  lease: BotRunLease,
  outcome: BotRunOutcome,
): Promise<BotRunRecord | null> {
  const [updated] = await tx
    .update(botRun)
    .set({
      status: outcome.status,
      failure_kind: outcome.status === 'failed' ? (outcome.failureKind ?? 'model_error') : null,
      failure_message: outcome.status === 'failed' ? (outcome.failureMessage ?? '模型执行失败') : null,
      result_summary: outcome.resultSummary ?? null,
      pending_state: null,
      lease_owner: null,
      lease_until: null,
      turns: outcome.turns,
      usage: outcome.usage ?? null,
      finished_at: sql`clock_timestamp()`,
      updated_at: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(botRun.id, lease.id),
        eq(botRun.status, 'running'),
        eq(botRun.lease_owner, lease.owner),
        eq(botRun.lease_epoch, lease.epoch),
      ),
    )
    .returning()
  if (!updated) return null
  if (outcome.usage) await addBotDailyUsage(tx, updated, outcome.usage)
  if (updated.routine_id) {
    await tx
      .update(botRoutine)
      .set({
        last_status: outcome.status,
        last_run_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botRoutine.id, updated.routine_id), eq(botRoutine.team_id, updated.team_id)))
  }
  await notifyBotStream(tx, {
    type: 'run',
    teamId: updated.team_id,
    chatId: updated.chat_id,
    runId: updated.id,
    status: updated.status,
  })
  return updated
}

async function cancelApprovalsForRuns(tx: BotRunTransaction, teamId: string, runIds: string[]) {
  if (runIds.length === 0) return
  const cancelled = await tx
    .update(botApproval)
    .set({
      status: 'cancelled',
      decided_at: sql`clock_timestamp()`,
      updated_at: sql`clock_timestamp()`,
    })
    .where(and(eq(botApproval.team_id, teamId), inArray(botApproval.run_id, runIds), eq(botApproval.status, 'pending')))
    .returning({ id: botApproval.id, chatId: botApproval.chat_id, rowId: botApproval.row_id })
  for (const item of cancelled) {
    const [updatedRow] = await tx
      .update(botChatRow)
      .set({
        updated_seq: sql`nextval('app.bot_chat_row_updated_seq')`,
        body: sql`${botChatRow.body} || '{"status":"cancelled"}'::jsonb`,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botChatRow.id, item.rowId), eq(botChatRow.team_id, teamId)))
      .returning({ updatedSeq: botChatRow.updated_seq })
    await notifyBotStream(tx, {
      type: 'approval',
      teamId,
      chatId: item.chatId,
      approvalId: item.id,
      rowId: item.rowId,
      ...(updatedRow ? { updatedSeq: updatedRow.updatedSeq } : {}),
      status: 'cancelled',
    })
  }
}

/**
 * 停止指定运行（支持队列中、等待审批或运行中），并联动取消其挂起审批与子代理。
 * @param tx 业务事务。
 * @param teamId 所属团队。
 * @param runId 待停止的运行标识。
 * @returns 更新后的运行状态；找不到返回 null。
 */
export async function stopSingleBotRun(
  tx: BotRunTransaction,
  teamId: string,
  runId: string,
): Promise<{ id: string; status: string } | null> {
  const [target] = await tx
    .select()
    .from(botRun)
    .where(and(eq(botRun.id, runId), eq(botRun.team_id, teamId)))
    .for('update')
  if (!target) return null
  if (!ACTIVE_RUN_STATUSES.includes(target.status as (typeof ACTIVE_RUN_STATUSES)[number])) {
    return { id: target.id, status: target.status }
  }

  // 同时停止由该运行派生的未完成子代理
  const childRuns = await tx
    .select({ id: botRun.id, status: botRun.status, chatId: botRun.chat_id })
    .from(botRun)
    .where(
      and(
        eq(botRun.team_id, teamId),
        eq(botRun.parent_run_id, target.id),
        inArray(botRun.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .for('update')
  const allIds = [target.id, ...childRuns.map((child) => child.id)]
  await cancelApprovalsForRuns(tx, teamId, allIds)

  const instantStopIds = [target, ...childRuns]
    .filter((item) => item.status === 'queued' || item.status === 'waiting_approval')
    .map((item) => item.id)
  if (instantStopIds.length > 0) {
    await tx
      .update(botRun)
      .set({
        status: 'stopped',
        stop_requested: true,
        pending_state: null,
        lease_owner: null,
        lease_until: null,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, instantStopIds)))
  }

  const runningIds = [target, ...childRuns].filter((item) => item.status === 'running').map((item) => item.id)
  if (runningIds.length > 0) {
    await tx
      .update(botRun)
      .set({ stop_requested: true, updated_at: sql`clock_timestamp()` })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, runningIds)))
  }

  const finalStatus = target.status === 'running' ? 'running' : 'stopped'
  await notifyBotStream(tx, {
    type: 'run',
    teamId,
    chatId: target.chat_id,
    runId: target.id,
    status: finalStatus,
  })
  return { id: target.id, status: finalStatus }
}

/**
 * 停用、删除 Bot 或模型连接失效时，停止该 Bot 的全部活跃运行及待审批项。
 * @param tx 业务事务。
 * @param teamId 所属团队。
 * @param botId 目标 Bot 标识。
 * @returns 已停止和已标记停止的运行处理完成。
 */
export async function stopRunsForBot(tx: BotRunTransaction, teamId: string, botId: string): Promise<void> {
  const rows = await tx
    .select({ id: botRun.id, chatId: botRun.chat_id, status: botRun.status })
    .from(botRun)
    .where(and(eq(botRun.team_id, teamId), eq(botRun.bot_id, botId), inArray(botRun.status, [...ACTIVE_RUN_STATUSES])))
    .for('update')
  if (rows.length === 0) return

  await cancelApprovalsForRuns(
    tx,
    teamId,
    rows.map((row) => row.id),
  )

  const nonRunningIds = rows.filter((row) => row.status !== 'running').map((row) => row.id)
  if (nonRunningIds.length > 0) {
    await tx
      .update(botRun)
      .set({
        status: 'stopped',
        stop_requested: true,
        pending_state: null,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, nonRunningIds)))
  }

  const runningIds = rows.filter((row) => row.status === 'running').map((row) => row.id)
  if (runningIds.length > 0) {
    await tx
      .update(botRun)
      .set({ stop_requested: true, updated_at: sql`clock_timestamp()` })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, runningIds)))
  }

  for (const row of rows) {
    await notifyBotStream(tx, {
      type: 'run',
      teamId,
      chatId: row.chatId,
      runId: row.id,
      status: row.status === 'running' ? 'running' : 'stopped',
    })
  }
}

/**
 * 成员被停用时，立即中止其触发的所有未完成 Bot 运行与待审批操作。
 * @param tx 团队成员状态变更事务。
 * @param teamId 所属团队。
 * @param triggerUserId 被停用的成员标识。
 * @param _actorId 发起变更的管理员标识（保留用于签名兼容）。
 * @returns 同事务内完成清理。
 */
export async function stopBotRunsForTriggerUser(
  tx: BotRunTransaction,
  teamId: string,
  triggerUserId: string,
  _actorId: string,
): Promise<void> {
  const rows = await tx
    .select({ id: botRun.id, chatId: botRun.chat_id, status: botRun.status })
    .from(botRun)
    .where(
      and(
        eq(botRun.team_id, teamId),
        eq(botRun.trigger_user_id, triggerUserId),
        inArray(botRun.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .for('update')
  if (rows.length === 0) return

  await cancelApprovalsForRuns(
    tx,
    teamId,
    rows.map((row) => row.id),
  )

  const nonRunningIds = rows.filter((row) => row.status !== 'running').map((row) => row.id)
  if (nonRunningIds.length > 0) {
    await tx
      .update(botRun)
      .set({
        status: 'stopped',
        stop_requested: true,
        pending_state: null,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, nonRunningIds)))
  }

  const runningIds = rows.filter((row) => row.status === 'running').map((row) => row.id)
  if (runningIds.length > 0) {
    await tx
      .update(botRun)
      .set({ stop_requested: true, updated_at: sql`clock_timestamp()` })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, runningIds)))
  }

  // 同时停用该成员创建的自动化任务
  await tx
    .update(botRoutine)
    .set({ enabled: false, updated_at: sql`clock_timestamp()` })
    .where(and(eq(botRoutine.team_id, teamId), eq(botRoutine.created_by, triggerUserId), eq(botRoutine.enabled, true)))
}

/**
 * 回收已过期租约的 Bot 运行与超时的非阻塞审批卡；由后台 Worker 周期调用。
 * @param db 平台数据库连接。
 * @param resumeLimit 进程意外中断后最多自动重排队次数。
 * @returns 回收统计。
 */
export async function reconcileExpiredBotRuns(
  db: Database,
  resumeLimit: number,
): Promise<{
  requeuedRuns: number
  failedRuns: number
  expiredApprovals: number
}> {
  let requeuedRuns = 0
  let failedRuns = 0
  let expiredApprovals = 0

  await db.transaction(async (tx) => {
    const staleRuns = await tx
      .select()
      .from(botRun)
      .where(and(eq(botRun.status, 'running'), lte(botRun.lease_until, sql`clock_timestamp()`)))
      .orderBy(asc(botRun.lease_until))
      .limit(20)
      .for('update', { skipLocked: true })

    for (const run of staleRuns) {
      if (run.stop_requested) {
        await tx
          .update(botRun)
          .set({
            status: 'stopped',
            lease_owner: null,
            lease_until: null,
            pending_state: null,
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botRun.id, run.id))
        await notifyBotStream(tx, {
          type: 'run',
          teamId: run.team_id,
          chatId: run.chat_id,
          runId: run.id,
          status: 'stopped',
        })
        continue
      }

      if (run.resume_count < resumeLimit) {
        await tx
          .update(botRun)
          .set({
            status: 'queued',
            lease_owner: null,
            lease_until: null,
            resume_count: run.resume_count + 1,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botRun.id, run.id))
        requeuedRuns += 1
        await notifyBotStream(tx, {
          type: 'run',
          teamId: run.team_id,
          chatId: run.chat_id,
          runId: run.id,
          status: 'queued',
        })
      } else {
        await tx
          .update(botRun)
          .set({
            status: 'failed',
            failure_kind: 'execution_interrupted',
            failure_message: 'Bot 执行进程租约超时且达到重试上限，运行已终止。',
            lease_owner: null,
            lease_until: null,
            pending_state: null,
            finished_at: sql`clock_timestamp()`,
            updated_at: sql`clock_timestamp()`,
          })
          .where(eq(botRun.id, run.id))
        failedRuns += 1
        await notifyBotStream(tx, {
          type: 'run',
          teamId: run.team_id,
          chatId: run.chat_id,
          runId: run.id,
          status: 'failed',
        })
      }
    }

    // 处理已超时的待审批项：将审批卡置为 expired，并将等待该审批的运行重新入队（带上超时拒绝结果让模型收尾）
    const staleApprovals = await tx
      .select()
      .from(botApproval)
      .where(and(eq(botApproval.status, 'pending'), lte(botApproval.expires_at, sql`clock_timestamp()`)))
      .orderBy(asc(botApproval.expires_at))
      .limit(20)
      .for('update', { skipLocked: true })

    for (const approval of staleApprovals) {
      await tx
        .update(botApproval)
        .set({
          status: 'expired',
          decided_at: sql`clock_timestamp()`,
          updated_at: sql`clock_timestamp()`,
        })
        .where(eq(botApproval.id, approval.id))
      const [updatedRow] = await tx
        .update(botChatRow)
        .set({
          updated_seq: sql`nextval('app.bot_chat_row_updated_seq')`,
          body: sql`${botChatRow.body} || '{"status":"expired"}'::jsonb`,
          updated_at: sql`clock_timestamp()`,
        })
        .where(and(eq(botChatRow.id, approval.row_id), eq(botChatRow.team_id, approval.team_id)))
        .returning({ updatedSeq: botChatRow.updated_seq })
      await tx
        .update(botRun)
        .set({
          status: 'queued',
          pending_state: sql`coalesce(${botRun.pending_state}, '{}'::jsonb) || ${JSON.stringify({
            approvalResolution: { approvalId: approval.id, decision: 'expired', note: '审批超时未确认，操作未执行。' },
          })}::jsonb`,
          updated_at: sql`clock_timestamp()`,
        })
        .where(and(eq(botRun.id, approval.run_id), eq(botRun.status, 'waiting_approval')))
      expiredApprovals += 1
      await notifyBotStream(tx, {
        type: 'approval',
        teamId: approval.team_id,
        chatId: approval.chat_id,
        approvalId: approval.id,
        rowId: approval.row_id,
        ...(updatedRow ? { updatedSeq: updatedRow.updatedSeq } : {}),
        status: 'expired',
      })
    }
  })

  return { requeuedRuns, failedRuns, expiredApprovals }
}

/**
 * 停止指定会话中所有的未完成运行和待审批项（如归档或软删除群聊时）。
 * @param tx 业务事务。
 * @param teamId 所属团队。
 * @param chatId 目标会话标识。
 * @returns 处理完成。
 */
export async function stopRunsForChat(tx: BotRunTransaction, teamId: string, chatId: string): Promise<void> {
  const rows = await tx
    .select({ id: botRun.id, status: botRun.status })
    .from(botRun)
    .where(
      and(eq(botRun.team_id, teamId), eq(botRun.chat_id, chatId), inArray(botRun.status, [...ACTIVE_RUN_STATUSES])),
    )
    .for('update')
  if (rows.length === 0) return

  await cancelApprovalsForRuns(
    tx,
    teamId,
    rows.map((row) => row.id),
  )

  const nonRunningIds = rows.filter((row) => row.status !== 'running').map((row) => row.id)
  if (nonRunningIds.length > 0) {
    await tx
      .update(botRun)
      .set({
        status: 'stopped',
        stop_requested: true,
        pending_state: null,
        finished_at: sql`clock_timestamp()`,
        updated_at: sql`clock_timestamp()`,
      })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, nonRunningIds)))
  }
  const runningIds = rows.filter((row) => row.status === 'running').map((row) => row.id)
  if (runningIds.length > 0) {
    await tx
      .update(botRun)
      .set({ stop_requested: true, updated_at: sql`clock_timestamp()` })
      .where(and(eq(botRun.team_id, teamId), inArray(botRun.id, runningIds)))
  }
  await tx
    .update(botChat)
    .set({ updated_at: sql`clock_timestamp()` })
    .where(and(eq(botChat.id, chatId), eq(botChat.team_id, teamId)))
}
