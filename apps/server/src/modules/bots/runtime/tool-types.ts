import type { TSchema } from 'typebox'
import type { Database } from '../../../platform/database/client.ts'
import type { BugsService } from '../../bugs/bugs.service.ts'
import type { CodeService } from '../../code/code.service.ts'
import type { DeliveryService } from '../../delivery/delivery.service.ts'
import type { BotActor } from '../../identity/identity.bot-delegation.ts'
import type { KnowledgeService } from '../../knowledge/knowledge.service.ts'
import type { PipelineService } from '../../pipeline/pipeline.service.ts'
import type { ProjectsService } from '../../projects/projects.service.ts'
import type { RequirementsService } from '../../requirements/requirements.service.ts'
import type { StorageService } from '../../storage/storage.service.ts'
import type { BotRoutinesService } from '../bots.routines.service.ts'
import type { BotPlatformDomain } from '../bots.schema.ts'

export type BotToolRisk = 'read' | 'write' | 'confirm'
export type BotToolDomain = BotPlatformDomain | 'core' | 'memory' | 'subagent' | 'routine' | 'web' | 'mcp'

export interface BotToolExecutionResult {
  text: string
  isError: boolean
  /** 若调用 `stay_silent`，指示本轮在群聊中保持沉默，不再写入额外助手消息。 */
  staySilent?: boolean
}

export interface BotRuntimeTool {
  name: string
  domain: BotToolDomain
  risk: BotToolRisk
  description: string
  parameters: TSchema | Record<string, unknown>
  /** 生成展示给审批人查看的中文操作摘要。 */
  summarize(args: Record<string, unknown>): string
  /** 执行工具并返回脱敏、限长的文本结果。 */
  execute(args: Record<string, unknown>, signal: AbortSignal): Promise<BotToolExecutionResult>
}

/** 执行进程直接注入的平台领域服务集合，避免任何内部 HTTP loopback。 */
export interface BotRuntimeServices {
  db: Database
  projects: ProjectsService
  requirements: RequirementsService
  bugs: BugsService
  code: CodeService
  pipeline: PipelineService
  delivery: DeliveryService
  knowledge: KnowledgeService
  storage: StorageService
  routines: BotRoutinesService
}

export interface BotToolActorContext {
  botActor: BotActor
}

const MAX_TOOL_OUTPUT_CHARS = 16_000

/**
 * 将平台领域服务的返回对象序列化为限长、安全的工具输出文本。
 * @param data 服务返回的任意视图或列表。
 * @returns 紧凑 JSON 文本，超出上限时明确标注截断。
 */
export function formatToolJson(data: unknown): string {
  const serialized = JSON.stringify(data, null, 2)
  if (!serialized) return '{}'
  if (serialized.length <= MAX_TOOL_OUTPUT_CHARS) return serialized
  return `${serialized.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（输出超过 ${MAX_TOOL_OUTPUT_CHARS} 字符，已截断，请缩小查询范围或分页）`
}
