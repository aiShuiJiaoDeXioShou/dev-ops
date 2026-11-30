import { and, desc, eq, inArray } from 'drizzle-orm'
import { Type } from 'typebox'
import type { BotActor } from '../../identity/identity.bot-delegation.ts'
import { findChatRowAttachment } from '../../attachments/conversation-attachments.read.ts'
import { appendChatRow } from '../bots.chat.rows.ts'
import type { BotRoutineEventType } from '../bots.routines.schema.ts'
import { enqueueBotRun, stopSingleBotRun, type BotRunRecord } from '../bots.run-queue.repository.ts'
import { snapshotBotSkills } from '../bots.skills.ts'
import { botRun } from '../bots.tables.ts'
import { redactChatContent } from './content.ts'
import type { MemoryStore } from './memory-store.ts'
import type { RuntimeSkillResource } from './skill-resources.ts'
import { formatToolJson, type BotRuntimeServices, type BotRuntimeTool } from './tool-types.ts'
import { executeWebFetch, executeWebSearch } from './web-tools.ts'

const MAX_ACTIVE_SUBAGENTS = 4
const MAX_ATTACHMENT_TEXT_BYTES = 128 * 1024

export interface CoreToolsOptions {
  services: BotRuntimeServices
  botActor: BotActor
  run: BotRunRecord
  chatKind: 'dm' | 'group'
  chatGeneration: number
  memoryStore: MemoryStore
  skills: readonly RuntimeSkillResource[]
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function optStr(args: Record<string, unknown>, key: string): string | undefined {
  const value = str(args, key)
  return value.length > 0 ? value : undefined
}

async function readStreamText(stream: AsyncIterable<Buffer | Uint8Array | string>): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const remaining = MAX_ATTACHMENT_TEXT_BYTES - total
    if (remaining <= 0) break
    chunks.push(buf.subarray(0, remaining))
    total += Math.min(buf.length, remaining)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * 构建云端 GrokBot 内置核心工具：长期记忆、技能展开、附件读取、隐藏子代理、自动化任务（Routine）、群聊静默与公网检索。
 * @param options 运行上下文、服务依赖、记忆端口与已绑定技能列表。
 * @returns 核心工具数组。
 */
export function createCoreTools(options: CoreToolsOptions): BotRuntimeTool[] {
  const { services, botActor, run, chatKind, chatGeneration, memoryStore, skills } = options
  const actor = botActor.user
  const tools: BotRuntimeTool[] = [
    // ===== 轻量记忆工具（直接读写 bot_memory） =====
    {
      name: 'memory_recall',
      domain: 'memory',
      risk: 'read',
      description: '检索当前 Bot 笔记及当前用户的个人画像记忆，用于回忆历史约定与偏好。',
      parameters: Type.Object({
        query: Type.String({ description: '检索关键词' }),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
      }),
      summarize: (args) => `检索长期记忆「${str(args, 'query').slice(0, 40)}」`,
      execute: async (args) => {
        try {
          const limit = typeof args.limit === 'number' ? args.limit : 8
          const items = await memoryStore.search(str(args, 'query'), limit)
          return { text: formatToolJson({ items }), isError: false }
        } catch (error) {
          return { text: `检索记忆失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },
    {
      name: 'memory_remember',
      domain: 'memory',
      risk: 'read',
      description:
        '记录一条有长期价值的记忆：scope=user 记录当前成员个人偏好，scope=bot 记录团队协作常识。不要记录密码或临时信息。',
      parameters: Type.Object({
        scope: Type.Union([Type.Literal('user'), Type.Literal('bot')]),
        content: Type.String({ minLength: 1, maxLength: 2000 }),
        essential: Type.Optional(Type.Boolean({ description: '是否常驻注入系统提示词，默认 false' })),
      }),
      summarize: (args) => `记录${str(args, 'scope') === 'bot' ? '团队' : '用户'}记忆`,
      execute: async (args) => {
        try {
          const scope = str(args, 'scope') === 'bot' ? 'bot' : 'user'
          const saved = await memoryStore.add({
            scope,
            content: str(args, 'content'),
            essential: Boolean(args.essential),
          })
          return { text: formatToolJson(saved), isError: false }
        } catch (error) {
          return { text: `保存记忆失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },
    {
      name: 'memory_forget',
      domain: 'memory',
      risk: 'read',
      description: '根据记忆 ID 删除已过时或错误的长期记忆。',
      parameters: Type.Object({ memoryId: Type.String({ description: '记忆 UUID' }) }),
      summarize: (args) => `删除记忆 ${str(args, 'memoryId')}`,
      execute: async (args) => {
        try {
          await memoryStore.remove(str(args, 'memoryId'))
          return { text: formatToolJson({ removed: true, memoryId: str(args, 'memoryId') }), isError: false }
        } catch (error) {
          return { text: `删除记忆失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },

    // ===== 技能与会话附件工具 =====
    {
      name: 'read_skill',
      domain: 'core',
      risk: 'read',
      description: '按标识符读取已配置给当前 Bot 的团队技能完整操作手册。',
      parameters: Type.Object({ identifier: Type.String({ description: '技能调用标识 identifier' }) }),
      summarize: (args) => `读取技能「${str(args, 'identifier')}」`,
      execute: async (args) => {
        const id = str(args, 'identifier')
        const matched = skills.find((s) => s.identifier === id || s.id === id)
        if (!matched) {
          return {
            text: `未找到技能「${id}」。可用技能：${skills.map((s) => s.identifier).join(', ') || '无'}`,
            isError: true,
          }
        }
        return { text: `# ${matched.name} (${matched.identifier})\n\n${matched.body}`, isError: false }
      },
    },
    {
      name: 'read_chat_attachment',
      domain: 'core',
      risk: 'read',
      description: '读取本会话消息中用户上传的文本类附件内容（日志、配置、Markdown、JSON、代码等）。',
      parameters: Type.Object({
        rowId: Type.String({ description: '包含该附件的消息行 ID' }),
        attachmentId: Type.String({ description: '附件 UUID' }),
      }),
      summarize: (args) => `读取会话附件 ${str(args, 'attachmentId')}`,
      execute: async (args) => {
        try {
          const row = await findChatRowAttachment(services.db, {
            teamId: run.team_id,
            chatId: run.chat_id,
            rowId: str(args, 'rowId'),
            attachmentId: str(args, 'attachmentId'),
          })
          if (!row) return { text: '附件不存在或不属于当前会话消息', isError: true }
          const adapter = await services.storage.adapterForBucketId(row.bucket_id)
          const stream = await adapter.get(row.storage_key)
          const text = await readStreamText(stream)
          return {
            text: redactChatContent(`文件名：${row.file_name}（${row.size_bytes} 字节）\n\n${text}`),
            isError: false,
          }
        } catch (error) {
          return { text: `读取附件失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },

    // ===== 自动化任务（Routine）管理工具 =====
    {
      name: 'routine_list',
      domain: 'routine',
      risk: 'read',
      description: '查看当前会话已配置的定时巡检或 DevOps 事件触发自动化任务（Routine）。',
      parameters: Type.Object({}),
      summarize: () => '查看会话自动化任务列表',
      execute: async () => {
        try {
          const list = await services.routines.list(actor, run.team_id, { chatId: run.chat_id })
          return { text: formatToolJson(list), isError: false }
        } catch (error) {
          return { text: `查询自动化任务失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },
    {
      name: 'routine_create',
      domain: 'routine',
      risk: 'write',
      description:
        '为当前 Bot 创建自动化任务（支持 5 段 Cron 定时，或监听 pipeline.run.failed / pipeline.run.succeeded / bug.created / requirement.submitted_for_test 平台事件）。',
      parameters: Type.Object({
        name: Type.String({ description: '自动化任务名称' }),
        prompt: Type.String({ description: '每次触发时 Bot 要执行的完整指令' }),
        triggerKind: Type.Union([Type.Literal('cron'), Type.Literal('event')]),
        cronExpression: Type.Optional(Type.String({ description: '5 段标准 Cron（triggerKind=cron 时必填）' })),
        timezone: Type.Optional(Type.String({ description: 'IANA 时区，默认 Asia/Shanghai' })),
        eventType: Type.Optional(
          Type.Union([
            Type.Literal('pipeline.run.failed'),
            Type.Literal('pipeline.run.succeeded'),
            Type.Literal('bug.created'),
            Type.Literal('requirement.submitted_for_test'),
          ]),
        ),
        eventProjectId: Type.Optional(Type.String({ description: '可选：限定监听的项目 UUID' })),
        executionMode: Type.Optional(Type.Union([Type.Literal('in_chat'), Type.Literal('alongside')])),
      }),
      summarize: (args) =>
        `创建自动化任务「${str(args, 'name')}」（${
          str(args, 'triggerKind') === 'cron'
            ? `Cron: ${str(args, 'cronExpression')}`
            : `事件: ${str(args, 'eventType')}`
        }）`,
      execute: async (args) => {
        try {
          const created = await services.routines.create(actor, run.team_id, {
            botId: run.bot_id,
            chatId: run.chat_id,
            name: str(args, 'name'),
            prompt: str(args, 'prompt'),
            triggerKind: str(args, 'triggerKind') === 'event' ? 'event' : 'cron',
            cronExpression: optStr(args, 'cronExpression'),
            timezone: optStr(args, 'timezone'),
            eventType: optStr(args, 'eventType') as BotRoutineEventType | undefined,
            eventProjectId: optStr(args, 'eventProjectId') ?? null,
            executionMode: str(args, 'executionMode') === 'alongside' ? 'alongside' : 'in_chat',
          })
          return { text: formatToolJson(created), isError: false }
        } catch (error) {
          return { text: `创建自动化任务失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },
    {
      name: 'routine_toggle',
      domain: 'routine',
      risk: 'write',
      description: '启用或暂停指定 ID 的自动化任务（Routine）。',
      parameters: Type.Object({
        routineId: Type.String({ description: '自动化任务 UUID' }),
        enabled: Type.Boolean(),
      }),
      summarize: (args) => `${args.enabled ? '启用' : '暂停'}自动化任务 ${str(args, 'routineId')}`,
      execute: async (args) => {
        try {
          const updated = await services.routines.toggle(actor, str(args, 'routineId'), Boolean(args.enabled))
          return { text: formatToolJson(updated), isError: false }
        } catch (error) {
          return { text: `更新自动化任务失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },

    // ===== 公网安全检索与读取工具 =====
    {
      name: 'web_search',
      domain: 'web',
      risk: 'read',
      description: '检索互联网公开资料、错误说明或技术文档摘要。',
      parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 200 }) }),
      summarize: (args) => `联网搜索「${str(args, 'query').slice(0, 40)}」`,
      execute: async (args, signal) => {
        try {
          const result = await executeWebSearch(str(args, 'query'), signal)
          return { text: redactChatContent(formatToolJson(result)), isError: false }
        } catch (error) {
          return { text: `联网搜索失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },
    {
      name: 'web_fetch',
      domain: 'web',
      risk: 'read',
      description: '读取指定公开 HTTP/HTTPS 网页的正文内容（禁止访问内网地址）。',
      parameters: Type.Object({ url: Type.String({ minLength: 8, maxLength: 2048 }) }),
      summarize: (args) => `读取公开网页 ${str(args, 'url').slice(0, 80)}`,
      execute: async (args, signal) => {
        try {
          const page = await executeWebFetch(str(args, 'url'), signal)
          return { text: redactChatContent(formatToolJson(page)), isError: false }
        } catch (error) {
          return { text: `读取网页失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
        }
      },
    },
  ]

  // ===== 隐藏 Subagent 工具（禁止子代理递归派生，上限 4 个并发活跃子代理） =====
  if (run.run_mode !== 'subagent') {
    tools.push(
      {
        name: 'spawn_subagent',
        domain: 'subagent',
        risk: 'read',
        description:
          '派发一个后台异步隐藏子代理并行排查耗时任务（如分析多份日志、逐个检查 PR/Bug）；不会阻塞当前对话，也不会在左侧新建会话，完成后自动把结论写回当前会话。单轮最多同时运行 4 个子代理。',
        parameters: Type.Object({
          label: Type.String({ minLength: 1, maxLength: 80, description: '简短中文标题，展示在会话进度卡片中' }),
          goal: Type.String({ minLength: 1, maxLength: 4_000, description: '交给子代理的完整目标、上下文与产出要求' }),
        }),
        summarize: (args) => `派发后台子代理「${str(args, 'label')}」`,
        execute: async (args) => {
          const label = redactChatContent(str(args, 'label')).slice(0, 80)
          const goal = redactChatContent(str(args, 'goal')).slice(0, 4_000)
          if (!label || !goal) return { text: '请提供子代理标题 label 与目标 goal', isError: true }
          try {
            const created = await services.db.transaction(async (tx) => {
              const active = await tx
                .select({ id: botRun.id })
                .from(botRun)
                .where(
                  and(
                    eq(botRun.team_id, run.team_id),
                    eq(botRun.chat_id, run.chat_id),
                    eq(botRun.run_mode, 'subagent'),
                    inArray(botRun.status, ['queued', 'running', 'waiting_approval']),
                  ),
                )
              if (active.length >= MAX_ACTIVE_SUBAGENTS) {
                throw new Error(`当前会话已有 ${MAX_ACTIVE_SUBAGENTS} 个运行中的后台任务，请等待完成或先停止后再派发`)
              }
              const skillVersions = await snapshotBotSkills(tx, run.team_id, run.bot_id)
              const subRun = await enqueueBotRun(tx, {
                teamId: run.team_id,
                chatId: run.chat_id,
                botId: run.bot_id,
                triggerUserId: run.trigger_user_id,
                parentRunId: run.id,
                subagentLabel: label,
                subagentGoal: goal,
                runMode: 'subagent',
                configSnapshot: { skillVersions },
              })
              const statusRow = await appendChatRow(tx, {
                teamId: run.team_id,
                chatId: run.chat_id,
                generation: chatGeneration,
                kind: 'subagent_status',
                speakerKind: 'bot',
                speakerId: run.bot_id,
                runId: subRun.id,
                body: {
                  subagentRunId: subRun.id,
                  label,
                  goal,
                  status: 'queued',
                },
              })
              return { subagentRunId: subRun.id, statusRowId: statusRow.id, label }
            })
            return {
              text: formatToolJson({
                ...created,
                note: '后台子代理已异步启动，不会阻塞当前对话，完成后会自动把结果摘要汇报回本会话。',
              }),
              isError: false,
            }
          } catch (error) {
            return { text: `派发子代理失败：${error instanceof Error ? error.message : '未知错误'}`, isError: true }
          }
        },
      },
      {
        name: 'list_subagents',
        domain: 'subagent',
        risk: 'read',
        description: '查看当前会话中最近派发的隐藏子代理及其执行状态和结果摘要。',
        parameters: Type.Object({}),
        summarize: () => '查看当前会话后台子代理状态',
        execute: async () => {
          const rows = await services.db
            .select({
              id: botRun.id,
              label: botRun.subagent_label,
              goal: botRun.subagent_goal,
              status: botRun.status,
              resultSummary: botRun.result_summary,
              failureMessage: botRun.failure_message,
              createdAt: botRun.created_at,
              finishedAt: botRun.finished_at,
            })
            .from(botRun)
            .where(
              and(eq(botRun.team_id, run.team_id), eq(botRun.chat_id, run.chat_id), eq(botRun.run_mode, 'subagent')),
            )
            .orderBy(desc(botRun.created_at))
            .limit(10)
          return { text: formatToolJson({ items: rows }), isError: false }
        },
      },
      {
        name: 'stop_subagent',
        domain: 'subagent',
        risk: 'read',
        description: '停止一个正在运行的隐藏子代理。',
        parameters: Type.Object({ subagentRunId: Type.String({ description: '子代理运行 UUID' }) }),
        summarize: (args) => `停止后台子代理 ${str(args, 'subagentRunId')}`,
        execute: async (args) => {
          const targetId = str(args, 'subagentRunId')
          const stopped = await services.db.transaction((tx) => stopSingleBotRun(tx, run.team_id, targetId))
          if (!stopped) return { text: '未找到指定后台子代理', isError: true }
          return { text: formatToolJson(stopped), isError: false }
        },
      },
    )
  }

  // ===== 群聊主动静默工具 =====
  if (chatKind === 'group' && run.run_mode === 'chat') {
    tools.push({
      name: 'stay_silent',
      domain: 'core',
      risk: 'read',
      description: '在群聊中如果当前消息不需要你发言或已有其他成员处理，调用此工具保持沉默，避免刷屏。',
      parameters: Type.Object({ reason: Type.Optional(Type.String({ description: '保持沉默的简短原因' })) }),
      summarize: () => '群聊保持沉默',
      execute: async (args) => ({
        text: optStr(args, 'reason') ?? '已选择保持沉默',
        isError: false,
        staySilent: true,
      }),
    })
  }

  return tools
}
