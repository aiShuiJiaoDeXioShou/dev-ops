import {
  clampThinkingLevel,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type Models,
  type Tool,
  type ToolCall,
  type ToolResultMessage,
} from '@earendil-works/pi-ai'
import { and, asc, eq, gte, sql } from 'drizzle-orm'
import type { Database } from '../../../platform/database/client.ts'
import { appendChatRow, updateChatRowBody, type BotChatRowRecord } from '../bots.chat.rows.ts'
import { botApproval, botChat, botChatRow, botToolPolicy } from '../bots.chat.tables.ts'
import {
  pauseBotRunForApproval,
  type BotRunFailureKind,
  type BotRunLease,
  type BotRunRecord,
} from '../bots.run-queue.repository.ts'
import type { BotThinkingLevel } from '../bots.schema.ts'
import { notifyBotStream } from '../bots.stream.ts'
import { redactChatContent, redactJsonSecrets } from './content.ts'
import type { MemoryEntry } from './memory-store.ts'
import type { RuntimeSkillResource } from './skill-resources.ts'
import type { BotRuntimeTool } from './tool-types.ts'

const MAX_TURNS = 16
const STREAM_FLUSH_INTERVAL_MS = 180
const COMPACTION_CHAR_THRESHOLD = 48_000
const COMPACTION_KEEP_RECENT_ROWS = 16

export interface AgentLoopUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  costKnown: boolean
}

export interface AgentLoopResult {
  status: 'succeeded' | 'waiting_approval' | 'failed' | 'stopped'
  failureKind?: BotRunFailureKind
  failureMessage?: string
  finalText: string
  turns: number
  usage: AgentLoopUsage
}

interface PendingApprovalState {
  messages: Message[]
  assistantMessage: AssistantMessage
  pendingToolCalls: ToolCall[]
  currentCallIndex: number
  approvalId: string
  approvalRowId: string
  approvalResolution?: {
    approvalId: string
    decision: 'approved' | 'always_allowed' | 'rejected' | 'expired'
    decidedByName?: string
    note?: string
  }
}

export interface RunAgentLoopInput {
  db: Database
  models: Models
  model: Model<string>
  run: BotRunRecord
  lease: BotRunLease
  botInfo: {
    id: string
    name: string
    responsibility: string
    instructions: string
    thinkingLevel: BotThinkingLevel
    approvalMode: 'ask' | 'never'
  }
  chatInfo: {
    id: string
    kind: 'dm' | 'group'
    name: string
    instructions: string
    generation: number
    compactionSummary: string | null
    compactedUpToSeq: number
  }
  teamContext: string
  essentialMemories: readonly MemoryEntry[]
  skills: readonly RuntimeSkillResource[]
  tools: readonly BotRuntimeTool[]
  approvalTtlMinutes: number
  signal: AbortSignal
  isStopRequested: () => boolean
}

function emptyUsage(): AgentLoopUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    costKnown: true,
  }
}

function accumulateUsage(target: AgentLoopUsage, message: AssistantMessage) {
  const usage = message.usage
  if (!usage) return
  target.inputTokens += Math.max(0, Math.floor(usage.input || 0))
  target.outputTokens += Math.max(0, Math.floor(usage.output || 0))
  target.cacheReadTokens += Math.max(0, Math.floor(usage.cacheRead || 0))
  target.cacheWriteTokens += Math.max(0, Math.floor(usage.cacheWrite || 0))
  if (typeof usage.cost?.total === 'number' && Number.isFinite(usage.cost.total)) {
    target.costUsd += Math.max(0, usage.cost.total)
  } else {
    target.costKnown = false
  }
}

function extractText(message: AssistantMessage): string {
  return message.content
    .filter((block): block is Extract<AssistantMessage['content'][number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

function extractToolCalls(message: AssistantMessage): ToolCall[] {
  return message.content.filter(
    (block): block is Extract<AssistantMessage['content'][number], { type: 'toolCall' }> => block.type === 'toolCall',
  )
}

function buildSystemPrompt(input: RunAgentLoopInput): string {
  const sections: string[] = [
    `你是运行在团队 DevOps 平台中的云端智能体「${input.botInfo.name}」。`,
    `核心职责：${input.botInfo.responsibility}`,
  ]

  if (input.botInfo.instructions.trim()) {
    sections.push(`## 智能体专属指令\n${input.botInfo.instructions.trim()}`)
  }
  if (input.teamContext.trim()) {
    sections.push(`## 团队共享上下文\n${input.teamContext.trim()}`)
  }
  if (input.essentialMemories.length > 0) {
    const botNotes = input.essentialMemories.filter((m) => m.scope === 'bot').map((m) => `- ${m.content}`)
    const userNotes = input.essentialMemories.filter((m) => m.scope === 'user').map((m) => `- ${m.content}`)
    const memLines: string[] = []
    if (botNotes.length > 0) memLines.push('### 团队笔记\n' + botNotes.join('\n'))
    if (userNotes.length > 0) memLines.push('### 当前成员偏好\n' + userNotes.join('\n'))
    sections.push(`## 常驻长期记忆\n${memLines.join('\n\n')}`)
  }
  if (input.skills.length > 0) {
    const index = input.skills.map((s) => `- \`${s.identifier}\`（${s.name}）：${s.summary}`).join('\n')
    sections.push(`## 可用团队技能（需要详细步骤时调用 read_skill 工具）\n${index}`)
  }
  if (input.chatInfo.kind === 'group') {
    sections.push(
      `## 群聊协作说明\n当前位于多人多 Bot 群聊「${input.chatInfo.name}」。${
        input.chatInfo.instructions.trim() ? `\n群聊规则：${input.chatInfo.instructions.trim()}` : ''
      }\n如当前话题不需要你发言，可调用 stay_silent 工具避免刷屏。`,
    )
  }

  if (input.run.run_mode === 'subagent') {
    sections.push(
      `## 当前模式：后台隐藏子代理\n任务标题：${input.run.subagent_label ?? '后台排查'}\n任务目标：${input.run.subagent_goal ?? ''}\n请专注完成该目标并在最终回复中给出清晰、简洁、可执行的中文总结，你的最终回复将自动回报给主会话。`,
    )
  } else if (input.run.run_mode === 'routine_in_chat' || input.run.run_mode === 'routine_alongside') {
    const snapshot = (input.run.config_snapshot ?? {}) as Record<string, unknown>
    const routineName = typeof snapshot.routineName === 'string' ? snapshot.routineName : '自动化任务'
    sections.push(
      `## 当前模式：自动化任务「${routineName}」\n请按任务指令完成核查与汇总，并用清晰简洁的中文给出结果与行动建议。`,
    )
  }

  sections.push(
    `## 通用工作原则\n- 所有回复默认使用简洁自然的中文。\n- 优先通过已授权的 DevOps 平台工具查询真实状态，严禁编造项目、需求、Bug、代码或流水线结果。\n- 当执行写操作被审批系统暂停或拒绝时，如实向用户说明状态，不强行重复触发。\n- 当前 UTC 时间：${new Date().toISOString()}。`,
  )
  return sections.join('\n\n')
}

function transcriptRowsToMessages(
  rows: readonly BotChatRowRecord[],
  compactionSummary: string | null,
  run: BotRunRecord,
): Message[] {
  const messages: Message[] = []
  if (compactionSummary?.trim()) {
    messages.push({
      role: 'user',
      content: `[历史对话压缩摘要]\n${compactionSummary.trim()}`,
      timestamp: Date.now(),
    })
  }

  // 子代理使用独立专注上下文，仅注入最近几条背景与专属目标，避免主对话噪声干扰。
  if (run.run_mode === 'subagent') {
    const recentBrief = rows
      .filter((r) => r.kind === 'user_message' || r.kind === 'assistant_message')
      .slice(-6)
      .map((r) => {
        const body = r.body as Record<string, unknown>
        const text = typeof body.text === 'string' ? body.text.slice(0, 600) : ''
        return `${r.kind === 'user_message' ? '[用户]' : '[助手]'} ${text}`
      })
      .join('\n')
    const promptParts = [
      recentBrief ? `以下是主会话近期背景摘要：\n${recentBrief}` : '',
      `请执行后台子代理任务「${run.subagent_label ?? '后台任务'}」：\n${run.subagent_goal ?? ''}`,
    ].filter(Boolean)
    messages.push({ role: 'user', content: promptParts.join('\n\n'), timestamp: Date.now() })
    return messages
  }

  // 旁路定时任务不混入主会话长历史，仅以任务指令与事件负载执行。
  if (run.run_mode === 'routine_alongside') {
    const snapshot = (run.config_snapshot ?? {}) as Record<string, unknown>
    const prompt = typeof snapshot.routinePrompt === 'string' ? snapshot.routinePrompt : ''
    const eventSummary = typeof snapshot.eventSummary === 'string' ? snapshot.eventSummary : ''
    const eventPayload = snapshot.eventPayload ? `\n事件详情：${JSON.stringify(snapshot.eventPayload)}` : ''
    messages.push({
      role: 'user',
      content: `${eventSummary ? `[触发事件] ${eventSummary}${eventPayload}\n\n` : ''}${prompt}`,
      timestamp: Date.now(),
    })
    return messages
  }

  for (const row of rows) {
    const body = (row.body ?? {}) as Record<string, unknown>
    const ts = row.created_at.getTime()
    if (row.kind === 'user_message') {
      const text = typeof body.text === 'string' ? body.text : ''
      const attachments = Array.isArray(body.attachments)
        ? (body.attachments as Array<{ id?: string; fileName?: string; sizeBytes?: number }>)
        : []
      const attachmentHint =
        attachments.length > 0
          ? `\n\n[用户附带了 ${attachments.length} 个附件（rowId=${row.id}）：${attachments
              .map((a) => `${a.fileName ?? '文件'}(id=${a.id ?? ''})`)
              .join('、')}，如需读取请调用 read_chat_attachment]`
          : ''
      messages.push({ role: 'user', content: `${text}${attachmentHint}`, timestamp: ts })
    } else if (row.kind === 'assistant_message') {
      const text = typeof body.text === 'string' ? body.text : ''
      if (text.trim()) {
        messages.push({
          role: 'assistant',
          content: [{ type: 'text', text }],
          api: 'openai-completions',
          provider: 'history',
          model: 'history',
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: 'stop',
          timestamp: ts,
        })
      }
    } else if (row.kind === 'subagent_status' && body.status === 'succeeded' && typeof body.summary === 'string') {
      messages.push({
        role: 'user',
        content: `[后台子代理「${String(body.label ?? '')}」已完成]\n${body.summary}`,
        timestamp: ts,
      })
    } else if (row.kind === 'approval_card' && body.status !== 'pending') {
      messages.push({
        role: 'user',
        content: `[审批结果] 工具 ${String(body.toolName ?? '')}（${String(body.summary ?? '')}）状态：${String(body.status ?? '')}`,
        timestamp: ts,
      })
    }
  }

  // 会话内定时任务在最新历史后附加本次定时指令与事件摘要
  if (run.run_mode === 'routine_in_chat') {
    const snapshot = (run.config_snapshot ?? {}) as Record<string, unknown>
    const prompt = typeof snapshot.routinePrompt === 'string' ? snapshot.routinePrompt : ''
    const eventSummary = typeof snapshot.eventSummary === 'string' ? snapshot.eventSummary : ''
    const eventPayload = snapshot.eventPayload ? `\n事件详情：${JSON.stringify(snapshot.eventPayload)}` : ''
    messages.push({
      role: 'user',
      content: `[自动化任务触发] ${eventSummary ? `${eventSummary}${eventPayload}\n\n` : ''}${prompt}`,
      timestamp: Date.now(),
    })
  }

  return messages
}

function estimateChars(messages: readonly Message[]): number {
  let total = 0
  for (const msg of messages) {
    if (typeof msg.content === 'string') total += msg.content.length
    else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === 'text') total += block.text.length
        else if (block.type === 'thinking') total += block.thinking.length
        else if (block.type === 'toolCall') total += JSON.stringify(block.arguments ?? {}).length + block.name.length
      }
    }
  }
  return total
}

async function maybeCompactHistory(
  input: RunAgentLoopInput,
  rows: BotChatRowRecord[],
): Promise<{
  compactedRows: BotChatRowRecord[]
  summary: string | null
}> {
  if (input.run.run_mode !== 'chat' || rows.length <= COMPACTION_KEEP_RECENT_ROWS + 6) {
    return { compactedRows: rows, summary: input.chatInfo.compactionSummary }
  }
  const initialMessages = transcriptRowsToMessages(rows, input.chatInfo.compactionSummary, input.run)
  if (estimateChars(initialMessages) < COMPACTION_CHAR_THRESHOLD) {
    return { compactedRows: rows, summary: input.chatInfo.compactionSummary }
  }

  // 将较早的历史压缩成紧凑摘要，并保留最近 N 行原样，保证长期 DM 时间线永不爆上下文。
  const splitIndex = rows.length - COMPACTION_KEEP_RECENT_ROWS
  const older = rows.slice(0, splitIndex)
  const recent = rows.slice(splitIndex)
  const lastOlderSeq = older.at(-1)?.seq ?? input.chatInfo.compactedUpToSeq
  const digestLines: string[] = []
  if (input.chatInfo.compactionSummary?.trim()) {
    digestLines.push(input.chatInfo.compactionSummary.trim().slice(0, 3_000))
  }
  for (const row of older) {
    if (row.kind !== 'user_message' && row.kind !== 'assistant_message') continue
    const text =
      typeof (row.body as Record<string, unknown>).text === 'string'
        ? ((row.body as Record<string, unknown>).text as string).replace(/\s+/gu, ' ').slice(0, 240)
        : ''
    if (text) digestLines.push(`${row.kind === 'user_message' ? '用户' : '助手'}：${text}`)
  }
  const nextSummary = digestLines.join('\n').slice(-6_000)

  await input.db
    .update(botChat)
    .set({
      compaction_summary: nextSummary,
      compacted_up_to_seq: lastOlderSeq,
      updated_at: sql`clock_timestamp()`,
    })
    .where(and(eq(botChat.id, input.chatInfo.id), eq(botChat.generation, input.chatInfo.generation)))

  return { compactedRows: recent, summary: nextSummary }
}

function classifyModelError(message: string): BotRunFailureKind {
  const lower = message.toLowerCase()
  if (
    lower.includes('context') &&
    (lower.includes('length') || lower.includes('overflow') || lower.includes('token'))
  ) {
    return 'context_overflow'
  }
  if (
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('429') ||
    lower.includes('insufficient')
  ) {
    return 'model_quota'
  }
  if (lower.includes('timeout') || lower.includes('abort')) return 'timeout'
  if (lower.includes('auth') || lower.includes('401') || lower.includes('403') || lower.includes('api key')) {
    return 'model_unavailable'
  }
  return 'model_error'
}

/**
 * 执行云端 GrokBot 轻量 Agent Loop：
 * 直接基于 `@earendil-works/pi-ai` 流式调用模型，实时写入单一事实源 `bot_chat_row` 并通过 PG NOTIFY 推送 SSE；
 * 遇需确认的写工具时创建非阻塞 `approval_card` 并挂起运行释放会话锁，审批决策后从 `pending_state` 无缝续跑。
 * @param input 模型、工具集、上下文、租约和停止信号。
 * @returns 最终状态、文本摘要、轮次与用量汇总。
 */
export async function runAgentLoop(input: RunAgentLoopInput): Promise<AgentLoopResult> {
  const { db, models, model, run, lease, botInfo, chatInfo, tools, signal, isStopRequested } = input
  const toolMap = new Map(tools.map((tool) => [tool.name, tool]))
  const piTools: Tool[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }))
  const systemPrompt = buildSystemPrompt(input)
  const usage = emptyUsage()
  let turns = run.turns
  let finalText = ''
  const writeTranscriptRows = run.run_mode !== 'subagent' && run.run_mode !== 'routine_alongside'

  // 1. 构建或从 pending_state 恢复上下文消息列表
  let messages: Message[]
  let resumeCalls: {
    pendingToolCalls: ToolCall[]
    startIndex: number
    approvalResolution?: PendingApprovalState['approvalResolution']
  } | null = null

  const rawPending = run.pending_state as Partial<PendingApprovalState> | null
  if (rawPending && Array.isArray(rawPending.messages) && Array.isArray(rawPending.pendingToolCalls)) {
    messages = [...rawPending.messages]
    resumeCalls = {
      pendingToolCalls: rawPending.pendingToolCalls,
      startIndex: typeof rawPending.currentCallIndex === 'number' ? rawPending.currentCallIndex : 0,
      approvalResolution: rawPending.approvalResolution,
    }
  } else {
    const rawRows = await db
      .select()
      .from(botChatRow)
      .where(
        and(
          eq(botChatRow.team_id, run.team_id),
          eq(botChatRow.chat_id, chatInfo.id),
          eq(botChatRow.generation, chatInfo.generation),
          chatInfo.compactedUpToSeq > 0 ? gte(botChatRow.seq, chatInfo.compactedUpToSeq + 1) : undefined,
        ),
      )
      .orderBy(asc(botChatRow.seq))
      .limit(200)
    const { compactedRows, summary } = await maybeCompactHistory(input, rawRows)
    messages = transcriptRowsToMessages(compactedRows, summary, run)
  }

  // 辅助：检查工具策略并决定是否需要挂起审批
  async function checkApprovalRequirement(tool: BotRuntimeTool): Promise<'allow' | 'deny' | 'ask'> {
    if (tool.risk === 'read') return 'allow'
    const [policy] = await db
      .select({ effect: botToolPolicy.effect })
      .from(botToolPolicy)
      .where(
        and(
          eq(botToolPolicy.team_id, run.team_id),
          eq(botToolPolicy.bot_id, botInfo.id),
          eq(botToolPolicy.tool_name, tool.name),
        ),
      )
    if (policy?.effect === 'allow') return 'allow'
    if (policy?.effect === 'deny') return 'deny'
    return botInfo.approvalMode === 'never' ? 'allow' : 'ask'
  }

  // 辅助：执行一批 ToolCall，若某调用需审批则写审批卡并挂起运行释放会话锁
  async function executeToolBatch(
    assistantMessage: AssistantMessage,
    calls: ToolCall[],
    startIndex: number,
    initialResolution?: PendingApprovalState['approvalResolution'],
  ): Promise<{ paused: boolean; staySilent: boolean }> {
    let staySilent = false
    for (let idx = startIndex; idx < calls.length; idx++) {
      if (signal.aborted || isStopRequested()) {
        return { paused: false, staySilent }
      }
      const call = calls[idx]!
      const tool = toolMap.get(call.name)
      const args = (call.arguments && typeof call.arguments === 'object' ? call.arguments : {}) as Record<
        string,
        unknown
      >

      if (!tool) {
        const missingResult: ToolResultMessage = {
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: 'text', text: `工具「${call.name}」不存在或未授权给当前 Bot。` }],
          isError: true,
          timestamp: Date.now(),
        }
        messages.push(missingResult)
        continue
      }

      // 判断是否命中刚才审批恢复的调用
      const resolution = idx === startIndex ? initialResolution : undefined
      let permitted = false
      let denyMessage: string | null = null

      if (resolution) {
        if (resolution.decision === 'approved' || resolution.decision === 'always_allowed') {
          permitted = true
        } else {
          denyMessage =
            resolution.decision === 'expired'
              ? '该写操作审批已超时未确认，操作未执行。'
              : `用户拒绝了该写操作${resolution.note ? `（说明：${resolution.note}）` : ''}，操作未执行。`
        }
      } else {
        const gate = await checkApprovalRequirement(tool)
        if (gate === 'allow') {
          permitted = true
        } else if (gate === 'deny') {
          denyMessage = `该工具「${tool.name}」已被策略禁止执行。`
        } else {
          // 创建非阻塞审批卡并挂起运行，释放会话锁！
          const summary = redactChatContent(tool.summarize(args)).slice(0, 400)
          const safeArgs = redactJsonSecrets(args)
          const expiresAt = new Date(Date.now() + input.approvalTtlMinutes * 60_000)

          const paused = await db.transaction(async (tx) => {
            const approvalRow = await appendChatRow(tx, {
              teamId: run.team_id,
              chatId: chatInfo.id,
              generation: chatInfo.generation,
              kind: 'approval_card',
              speakerKind: 'bot',
              speakerId: botInfo.id,
              runId: run.id,
              body: {
                approvalId: '',
                toolName: tool.name,
                toolDomain: tool.domain,
                summary,
                args: safeArgs,
                status: 'pending',
                expiresAt: expiresAt.toISOString(),
              },
            })
            const [approval] = await tx
              .insert(botApproval)
              .values({
                team_id: run.team_id,
                chat_id: chatInfo.id,
                run_id: run.id,
                row_id: approvalRow.id,
                bot_id: botInfo.id,
                trigger_user_id: run.trigger_user_id,
                tool_name: tool.name,
                tool_domain: tool.domain,
                summary,
                args: safeArgs,
                status: 'pending',
                expires_at: expiresAt,
              })
              .returning()
            if (!approval) throw new Error('未能创建工具审批记录')

            await updateChatRowBody(tx, run.team_id, chatInfo.id, approvalRow.id, {
              approvalId: approval.id,
              toolName: tool.name,
              toolDomain: tool.domain,
              summary,
              args: safeArgs,
              status: 'pending',
              expiresAt: expiresAt.toISOString(),
            })

            const pendingState: PendingApprovalState = {
              messages,
              assistantMessage,
              pendingToolCalls: calls,
              currentCallIndex: idx,
              approvalId: approval.id,
              approvalRowId: approvalRow.id,
            }
            const ok = await pauseBotRunForApproval(
              tx,
              lease,
              pendingState as unknown as Record<string, unknown>,
              turns,
              usage,
            )
            if (ok) {
              await notifyBotStream(tx, {
                type: 'approval',
                teamId: run.team_id,
                chatId: chatInfo.id,
                approvalId: approval.id,
                rowId: approvalRow.id,
                status: 'pending',
              })
            }
            return ok
          })
          if (paused) return { paused: true, staySilent: false }
          return { paused: false, staySilent: false }
        }
      }

      if (!permitted) {
        messages.push({
          role: 'toolResult',
          toolCallId: call.id,
          toolName: tool.name,
          content: [{ type: 'text', text: denyMessage ?? '操作未获批准' }],
          isError: true,
          timestamp: Date.now(),
        })
        continue
      }

      // 写入工具执行中记录行（仅主会话展示）
      const summary = redactChatContent(tool.summarize(args)).slice(0, 240)
      const safeArgs = redactJsonSecrets(args)
      let toolRowId: string | null = null
      if (writeTranscriptRows) {
        const createdRow = await db.transaction((tx) =>
          appendChatRow(tx, {
            teamId: run.team_id,
            chatId: chatInfo.id,
            generation: chatInfo.generation,
            kind: 'tool_call',
            speakerKind: 'bot',
            speakerId: botInfo.id,
            runId: run.id,
            body: {
              toolCallId: call.id,
              toolName: tool.name,
              domain: tool.domain,
              summary,
              args: safeArgs,
              status: 'running',
            },
          }),
        )
        toolRowId = createdRow.id
      }

      const startedMs = Date.now()
      const outcome = await tool.execute(args, signal)
      const durationMs = Math.max(0, Date.now() - startedMs)
      if (outcome.staySilent) staySilent = true

      if (writeTranscriptRows && toolRowId) {
        await updateChatRowBody(db, run.team_id, chatInfo.id, toolRowId, {
          toolCallId: call.id,
          toolName: tool.name,
          domain: tool.domain,
          summary,
          args: safeArgs,
          status: outcome.isError ? 'failed' : 'succeeded',
          outputPreview: redactChatContent(outcome.text).slice(0, 600),
          isError: outcome.isError,
          durationMs,
        })
      }

      messages.push({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: tool.name,
        content: [{ type: 'text', text: redactChatContent(outcome.text) }],
        isError: outcome.isError,
        timestamp: Date.now(),
        durationMs,
      })
    }
    return { paused: false, staySilent }
  }

  // 若本次是从 waiting_approval 恢复，先完成上次中断的那批工具调用
  if (resumeCalls) {
    const assistantMsg = rawPending?.assistantMessage
    if (assistantMsg) {
      const batch = await executeToolBatch(
        assistantMsg,
        resumeCalls.pendingToolCalls,
        resumeCalls.startIndex,
        resumeCalls.approvalResolution,
      )
      if (batch.paused) {
        return { status: 'waiting_approval', finalText, turns, usage }
      }
      if (batch.staySilent) {
        return { status: 'succeeded', finalText: '', turns, usage }
      }
    }
  }

  // 2. 主循环：流式请求模型 -> 实时更新 assistant_message 行 -> 执行工具调用 -> 直到无工具或达轮次上限
  const clampedLevel = botInfo.thinkingLevel === 'off' ? 'off' : clampThinkingLevel(model, botInfo.thinkingLevel)
  const reasoning = clampedLevel === 'off' ? undefined : clampedLevel

  while (turns < MAX_TURNS) {
    if (signal.aborted || isStopRequested()) {
      return { status: 'stopped', finalText, turns, usage }
    }
    turns += 1

    const context: Context = {
      systemPrompt,
      messages,
      ...(piTools.length > 0 ? { tools: piTools } : {}),
    }

    let streamRowId: string | null = null
    let streamedText = ''
    let streamedThinking = ''
    let lastFlushAt = 0

    const flushStreamingRow = async (status: 'streaming' | 'done' | 'stopped' | 'failed', errorMessage?: string) => {
      if (!writeTranscriptRows) return
      const safeText = redactChatContent(streamedText)
      const safeThinking = streamedThinking ? redactChatContent(streamedThinking).slice(0, 8_000) : undefined
      if (!streamRowId) {
        if (!safeText && !safeThinking && status === 'streaming') return
        const row = await db.transaction((tx) =>
          appendChatRow(tx, {
            teamId: run.team_id,
            chatId: chatInfo.id,
            generation: chatInfo.generation,
            kind: 'assistant_message',
            speakerKind: 'bot',
            speakerId: botInfo.id,
            runId: run.id,
            body: {
              text: safeText,
              ...(safeThinking ? { thinking: safeThinking } : {}),
              status,
              ...(errorMessage ? { errorMessage } : {}),
            },
          }),
        )
        streamRowId = row.id
        lastFlushAt = Date.now()
        return
      }
      await updateChatRowBody(db, run.team_id, chatInfo.id, streamRowId, {
        text: safeText,
        ...(safeThinking ? { thinking: safeThinking } : {}),
        status,
        ...(errorMessage ? { errorMessage } : {}),
      })
      lastFlushAt = Date.now()
    }

    let finalMessage: AssistantMessage | null = null
    let streamErrorMessage: string | null = null

    try {
      const eventStream = models.streamSimple(model, context, {
        signal,
        ...(reasoning ? { reasoning } : {}),
      })

      for await (const event of eventStream) {
        if (signal.aborted || isStopRequested()) break
        if (event.type === 'text_delta') {
          streamedText += event.delta
          if (Date.now() - lastFlushAt >= STREAM_FLUSH_INTERVAL_MS) {
            await flushStreamingRow('streaming')
          }
        } else if (event.type === 'thinking_delta') {
          streamedThinking += event.delta
        } else if (event.type === 'text_end') {
          streamedText = event.content
          await flushStreamingRow('streaming')
        } else if (event.type === 'done') {
          finalMessage = event.message
        } else if (event.type === 'error') {
          finalMessage = event.error
          streamErrorMessage = event.error.errorMessage ?? '模型响应出错'
        }
      }
      if (!finalMessage) {
        finalMessage = await eventStream.result().catch(() => null)
      }
    } catch (error) {
      streamErrorMessage = error instanceof Error ? error.message : '模型调用异常'
    }

    if (signal.aborted || isStopRequested()) {
      if (streamRowId) await flushStreamingRow('stopped')
      return { status: 'stopped', finalText: redactChatContent(streamedText), turns, usage }
    }

    if (streamErrorMessage || !finalMessage || finalMessage.stopReason === 'error') {
      const errText = redactChatContent(streamErrorMessage ?? finalMessage?.errorMessage ?? '模型服务返回错误')
      if (streamRowId) await flushStreamingRow('failed', errText)
      return {
        status: 'failed',
        failureKind: classifyModelError(errText),
        failureMessage: errText.slice(0, 500),
        finalText: redactChatContent(streamedText),
        turns,
        usage,
      }
    }

    accumulateUsage(usage, finalMessage)
    const assistantText = extractText(finalMessage)
    if (assistantText) {
      streamedText = assistantText
      finalText = redactChatContent(assistantText)
    }

    const toolCalls = extractToolCalls(finalMessage)
    if (streamRowId || (writeTranscriptRows && assistantText.trim().length > 0)) {
      await flushStreamingRow('done')
    }

    messages.push(finalMessage)

    if (toolCalls.length === 0) {
      return { status: 'succeeded', finalText, turns, usage }
    }

    const batch = await executeToolBatch(finalMessage, toolCalls, 0)
    if (batch.paused) {
      return { status: 'waiting_approval', finalText, turns, usage }
    }
    if (batch.staySilent) {
      return { status: 'succeeded', finalText: '', turns, usage }
    }
  }

  return {
    status: 'failed',
    failureKind: 'turn_limit',
    failureMessage: `单次运行已达到最大工具轮次上限（${MAX_TURNS} 轮）`,
    finalText,
    turns,
    usage,
  }
}
