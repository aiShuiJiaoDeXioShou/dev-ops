import type { CredentialStore, Models } from '@earendil-works/pi-ai'
import { and, eq, isNull } from 'drizzle-orm'
import { Check } from 'typebox/value'
import type { AppConfig } from '../../../platform/config/env.ts'
import type { SecretCipher } from '../../configuration/configuration.crypto.ts'
import type { BotActor } from '../../identity/identity.bot-delegation.ts'
import { authUser, teamMember } from '../../identity/identity.tables.ts'
import { appendChatRow, updateChatRowBody } from '../bots.chat.rows.ts'
import { botChat, botChatRow } from '../bots.chat.tables.ts'
import {
  finishBotRun,
  heartbeatBotRunLease,
  type BotRunFailureKind,
  type BotRunLease,
  type BotRunRecord,
} from '../bots.run-queue.repository.ts'
import {
  botApprovalModeSchema,
  botEnabledDomainsSchema,
  botThinkingLevelSchema,
  type BotPlatformDomain,
} from '../bots.schema.ts'
import { skillVersionsOf } from '../bots.skills.ts'
import { bot, botModelConnection } from '../bots.tables.ts'
import { readTeamBotContext } from '../bots.team-context.ts'
import { runAgentLoop } from './agent-loop.ts'
import { redactChatContent } from './content.ts'
import { createCoreTools } from './core-tools.ts'
import { createPgCredentialStore } from './credential-store.ts'
import { openMcpToolSession, type McpRuntimeSession } from './mcp-client.ts'
import { readBotMcpServers } from './mcp-configuration.ts'
import { fetchBotMcp } from './mcp-fetch.ts'
import { createPgMemoryStore, readEssentialMemories } from './memory-store.ts'
import { createRuntimeModels } from './model-catalog.ts'
import { createPlatformTools } from './platform-tools.ts'
import { readRuntimeSkills } from './skill-resources.ts'
import type { BotRuntimeServices, BotRuntimeTool } from './tool-types.ts'

export type ModelsFactory = (credentials: CredentialStore) => Models

export interface ExecuteBotRunDeps {
  config: AppConfig
  services: BotRuntimeServices
  cipher: SecretCipher | null
  createModels?: ModelsFactory
  onFailure?: (run: BotRunRecord) => void
}

async function updateSubagentStatusRow(
  services: BotRuntimeServices,
  run: BotRunRecord,
  patch: { status: string; summary?: string; failureMessage?: string },
) {
  if (run.run_mode !== 'subagent') return
  const [row] = await services.db
    .select()
    .from(botChatRow)
    .where(
      and(
        eq(botChatRow.team_id, run.team_id),
        eq(botChatRow.chat_id, run.chat_id),
        eq(botChatRow.run_id, run.id),
        eq(botChatRow.kind, 'subagent_status'),
      ),
    )
  if (!row) return
  await updateChatRowBody(services.db, run.team_id, run.chat_id, row.id, {
    ...(row.body as Record<string, unknown>),
    ...patch,
  })
}

/**
 * 执行一条已拿到租约的云端 GrokBot 运行（覆盖私聊、群聊、审批续跑、隐藏子代理与定时任务）。
 * @param deps 配置、平台领域服务、凭据解密器与可选模型集合工厂（测试可注入 fauxProvider）。
 * @param run 已领取的运行记录。
 * @param shutdown 执行进程关闭信号。
 * @returns 运行结束、挂起等待审批或被中止后完成。
 */
export async function executeClaimedBotRun(
  deps: ExecuteBotRunDeps,
  run: BotRunRecord,
  shutdown: AbortSignal,
): Promise<void> {
  const { config, services, cipher } = deps
  const db = services.db
  const lease: BotRunLease = {
    id: run.id,
    owner: run.lease_owner ?? '',
    epoch: run.lease_epoch,
  }

  const runController = new AbortController()
  const timeoutSignal = AbortSignal.timeout(config.BOT_RUN_TIMEOUT_SECONDS * 1_000)
  const signal = AbortSignal.any([shutdown, runController.signal, timeoutSignal])
  let stopRequested = run.stop_requested

  const heartbeat = setInterval(() => {
    void heartbeatBotRunLease(db, lease, config.BOT_LEASE_TTL_SECONDS)
      .then((state) => {
        if (!state.alive || state.stopRequested) {
          stopRequested = true
          runController.abort()
        }
      })
      .catch(() => {
        runController.abort()
      })
  }, config.BOT_LEASE_HEARTBEAT_SECONDS * 1_000)

  let mcpSession: McpRuntimeSession | null = null

  async function failRun(kind: BotRunFailureKind, message: string, turns = run.turns, usage?: unknown) {
    const safeMsg = redactChatContent(message).slice(0, 500)
    await updateSubagentStatusRow(services, run, { status: 'failed', failureMessage: safeMsg })
    await db.transaction(async (tx) => {
      await finishBotRun(tx, lease, {
        status: 'failed',
        failureKind: kind,
        failureMessage: safeMsg,
        turns,
        usage,
      })
      if (run.run_mode === 'chat' || run.run_mode === 'routine_in_chat') {
        const [chat] = await tx
          .select({ generation: botChat.generation })
          .from(botChat)
          .where(eq(botChat.id, run.chat_id))
        if (chat) {
          await appendChatRow(tx, {
            teamId: run.team_id,
            chatId: run.chat_id,
            generation: chat.generation,
            kind: 'system_notice',
            speakerKind: 'system',
            runId: run.id,
            body: { level: 'error', text: safeMsg },
          })
        }
      }
    })
    deps.onFailure?.(run)
  }

  try {
    // 1. 校验 Bot、会话、触发成员及模型连接仍然有效
    const [[botRow], [chatRow], [triggerUser]] = await Promise.all([
      db
        .select()
        .from(bot)
        .where(and(eq(bot.id, run.bot_id), eq(bot.team_id, run.team_id), isNull(bot.deleted_at))),
      db
        .select()
        .from(botChat)
        .where(and(eq(botChat.id, run.chat_id), eq(botChat.team_id, run.team_id), isNull(botChat.deleted_at))),
      db
        .select({
          id: authUser.id,
          name: authUser.name,
          email: authUser.email,
          image: authUser.image,
          status: teamMember.status,
        })
        .from(authUser)
        .innerJoin(teamMember, and(eq(teamMember.user_id, authUser.id), eq(teamMember.team_id, run.team_id)))
        .where(eq(authUser.id, run.trigger_user_id)),
    ])

    if (!botRow || botRow.status !== 'enabled') {
      await failRun('model_unavailable', '智能体已停用或已删除，本次运行已取消。')
      return
    }
    if (!chatRow || chatRow.archived_at !== null) {
      await db.transaction((tx) => finishBotRun(tx, lease, { status: 'stopped', turns: run.turns }))
      return
    }
    if (!triggerUser || triggerUser.status !== 'active') {
      await db.transaction((tx) => finishBotRun(tx, lease, { status: 'stopped', turns: run.turns }))
      return
    }
    if (!botRow.model_connection_id || !botRow.model_id) {
      await failRun('model_unavailable', '该智能体尚未绑定可用模型。')
      return
    }

    const [connection] = await db
      .select({
        id: botModelConnection.id,
        providerId: botModelConnection.provider_id,
        status: botModelConnection.status,
      })
      .from(botModelConnection)
      .where(and(eq(botModelConnection.id, botRow.model_connection_id), eq(botModelConnection.team_id, run.team_id)))
    if (!connection || connection.status !== 'active') {
      await failRun('model_unavailable', '该智能体绑定的模型连接当前不可用。')
      return
    }

    const credentials = createPgCredentialStore({
      db,
      cipher,
      teamId: run.team_id,
      connectionId: connection.id,
    })
    const models = (deps.createModels ?? createRuntimeModels)(credentials)
    const model = models.getModel(connection.providerId, botRow.model_id)
    if (!model) {
      await failRun('model_unavailable', `执行服务中找不到模型 ${connection.providerId}/${botRow.model_id}。`)
      return
    }

    // 2. 更新子代理或 Routine 开始横幅
    if (run.run_mode === 'subagent') {
      await updateSubagentStatusRow(services, run, { status: 'running' })
    } else if (
      (run.run_mode === 'routine_in_chat' || run.run_mode === 'routine_alongside') &&
      run.turns === 0 &&
      !run.pending_state
    ) {
      const snapshot = (run.config_snapshot ?? {}) as Record<string, unknown>
      await db.transaction((tx) =>
        appendChatRow(tx, {
          teamId: run.team_id,
          chatId: chatRow.id,
          generation: chatRow.generation,
          kind: 'routine_banner',
          speakerKind: 'system',
          runId: run.id,
          body: {
            routineId: run.routine_id,
            routineName: typeof snapshot.routineName === 'string' ? snapshot.routineName : '自动化任务',
            triggerKind: snapshot.triggerKind === 'event' ? 'event' : 'cron',
            executionMode: run.run_mode === 'routine_alongside' ? 'alongside' : 'in_chat',
            ...(typeof snapshot.eventSummary === 'string' ? { summary: snapshot.eventSummary } : {}),
          },
        }),
      )
    }

    // 3. 组装上下文、长期记忆、技能、白名单平台工具、核心工具与远程 MCP 工具
    const [teamContextRes, essentialMemories, skills, mcpConfigs] = await Promise.all([
      readTeamBotContext(db, run.team_id),
      readEssentialMemories(db, { teamId: run.team_id, botId: botRow.id, userId: triggerUser.id }),
      readRuntimeSkills(db, run.team_id, skillVersionsOf(run.config_snapshot) ?? []),
      readBotMcpServers(db, cipher, run.team_id, botRow.id),
    ])

    mcpSession = await openMcpToolSession(mcpConfigs, fetchBotMcp, signal)
    const mcpTools: BotRuntimeTool[] = mcpSession.tools.map((item) => ({
      name: item.toolName,
      domain: 'mcp',
      risk: item.readOnly ? 'read' : 'write',
      description: item.description,
      parameters: item.parameters,
      summarize: () => `调用 MCP 工具 ${item.serverName}/${item.remoteName}`,
      execute: (args, callSignal) => item.execute(args, callSignal),
    }))

    const botActor: BotActor = {
      user: {
        id: triggerUser.id,
        name: triggerUser.name,
        email: triggerUser.email,
      },
      credential: 'bot',
      teamId: run.team_id,
      viaBotId: botRow.id,
      runId: run.id,
      leaseEpoch: run.lease_epoch,
    }

    const enabledDomains: BotPlatformDomain[] = Check(botEnabledDomainsSchema, botRow.enabled_domains)
      ? botRow.enabled_domains
      : []
    const thinkingLevel = Check(botThinkingLevelSchema, botRow.thinking_level) ? botRow.thinking_level : 'medium'
    const approvalMode = Check(botApprovalModeSchema, botRow.approval_mode) ? botRow.approval_mode : 'ask'
    const memoryStore = createPgMemoryStore(db, run, lease)

    const allTools: BotRuntimeTool[] = [
      ...createPlatformTools(services, botActor, enabledDomains),
      ...createCoreTools({
        services,
        botActor,
        run,
        chatKind: chatRow.kind === 'group' ? 'group' : 'dm',
        chatGeneration: chatRow.generation,
        memoryStore,
        skills,
      }),
      ...mcpTools,
    ]

    // 4. 运行轻量 Agent Loop
    const outcome = await runAgentLoop({
      db,
      models,
      model,
      run,
      lease,
      botInfo: {
        id: botRow.id,
        name: botRow.name,
        responsibility: botRow.responsibility,
        instructions: botRow.instructions,
        thinkingLevel,
        approvalMode,
      },
      chatInfo: {
        id: chatRow.id,
        kind: chatRow.kind === 'group' ? 'group' : 'dm',
        name: chatRow.name,
        instructions: chatRow.instructions,
        generation: chatRow.generation,
        compactionSummary: chatRow.compaction_summary,
        compactedUpToSeq: chatRow.compacted_up_to_seq,
      },
      teamContext: teamContextRes.content,
      essentialMemories,
      skills,
      tools: allTools,
      approvalTtlMinutes: config.BOT_APPROVAL_TTL_MINUTES,
      signal,
      isStopRequested: () => stopRequested,
    })

    // 5. 终态收口与子代理/旁路任务摘要回报
    if (outcome.status === 'waiting_approval') {
      await updateSubagentStatusRow(services, run, { status: 'waiting_approval' })
      return
    }
    if (outcome.status === 'stopped') {
      await updateSubagentStatusRow(services, run, { status: 'stopped' })
      await db.transaction((tx) =>
        finishBotRun(tx, lease, { status: 'stopped', turns: outcome.turns, usage: outcome.usage }),
      )
      return
    }
    if (outcome.status === 'failed') {
      await failRun(
        outcome.failureKind ?? 'model_error',
        outcome.failureMessage ?? '模型执行失败',
        outcome.turns,
        outcome.usage,
      )
      return
    }

    const summary = redactChatContent(outcome.finalText).slice(0, 4_000)
    await updateSubagentStatusRow(services, run, { status: 'succeeded', summary })

    await db.transaction(async (tx) => {
      await finishBotRun(tx, lease, {
        status: 'succeeded',
        resultSummary: summary || null,
        turns: outcome.turns,
        usage: outcome.usage,
      })
      // 旁路定时任务在完成后以一条清爽助手摘要消息回报到会话中
      if (run.run_mode === 'routine_alongside' && summary) {
        await appendChatRow(tx, {
          teamId: run.team_id,
          chatId: chatRow.id,
          generation: chatRow.generation,
          kind: 'assistant_message',
          speakerKind: 'bot',
          speakerId: botRow.id,
          runId: run.id,
          body: { text: summary, status: 'done' },
        })
      }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : '执行服务内部异常'
    await failRun('model_error', message)
  } finally {
    clearInterval(heartbeat)
    if (mcpSession) await mcpSession.close().catch(() => undefined)
  }
}
