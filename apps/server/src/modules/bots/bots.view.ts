import { Check } from 'typebox/value'
import { skillVersionsOf } from './bots.skills.ts'
import {
  botApprovalModeSchema,
  botEnabledDomainsSchema,
  botThinkingLevelSchema,
  type BotRunSummary,
  type BotView,
} from './bots.schema.ts'
import type { bot, botRun } from './bots.tables.ts'

export type BotViewRecord = {
  record: typeof bot.$inferSelect
  ownerName: string | null
  connectionName: string | null
  connectionStatus: string | null
  hasModel: boolean
  workerOnline: boolean
  lastActiveAt: Date | null
}

/**
 * 综合 Bot 开关、模型绑定和执行进程状态，返回当前首要不可用原因。
 * @param row Bot 及模型目录、连接和执行能力投影。
 * @returns 用于接口与界面展示的可用性。
 */
export function botAvailability(row: BotViewRecord): BotView['availability'] {
  if (row.record.status === 'disabled' || row.record.deleted_at !== null) return 'disabled'
  if (!row.record.model_connection_id || !row.record.model_id) return 'model_unbound'
  if (row.connectionStatus !== 'active' || !row.hasModel) return 'model_unavailable'
  if (!row.workerOnline) return 'worker_offline'
  return 'available'
}

/**
 * 生成 Bot 的安全响应，不暴露连接凭据。
 * @param row Bot 配置和安全关联字段。
 * @param skillIds 已配置的技能标识。
 * @returns Bot 响应；数据库枚举不合法时抛错。
 */
export function toBotView(row: BotViewRecord, skillIds: string[]): BotView {
  const { record } = row
  if (record.status !== 'enabled' && record.status !== 'disabled') throw new Error('数据库中的 Bot 状态不合法')
  if (!Check(botThinkingLevelSchema, record.thinking_level)) throw new Error('数据库中的 Bot 推理深度不合法')
  if (!Check(botApprovalModeSchema, record.approval_mode)) throw new Error('数据库中的 Bot 审批策略不合法')
  if (!Check(botEnabledDomainsSchema, record.enabled_domains)) throw new Error('数据库中的 Bot 授权业务域不合法')
  return {
    id: record.id,
    teamId: record.team_id,
    name: record.name,
    responsibility: record.responsibility,
    instructions: record.instructions,
    avatarKey: record.avatar_key,
    ownerUserId: record.owner_user_id,
    ownerName: row.ownerName,
    status: record.status,
    availability: botAvailability(row),
    configVersion: record.config_version,
    thinkingLevel: record.thinking_level,
    approvalMode: record.approval_mode,
    enabledDomains: record.enabled_domains,
    modelConnectionId: record.model_connection_id,
    connectionName: row.connectionName,
    modelId: record.model_id,
    updatedAt: record.updated_at.toISOString(),
    lastActiveAt: row.lastActiveAt?.toISOString() ?? null,
    skillIds,
  }
}

/**
 * 将运行记录转换为会话成员可查看的运行摘要。
 * @param row Bot 运行记录。
 * @returns 不含提示词、连接凭据和工具输入的摘要。
 * @throws 数据库中的运行状态或模式不合法时抛错。
 */
export function toBotRunSummary(row: typeof botRun.$inferSelect): BotRunSummary {
  const { status, run_mode: runMode } = row
  if (
    status !== 'queued' &&
    status !== 'running' &&
    status !== 'waiting_approval' &&
    status !== 'succeeded' &&
    status !== 'failed' &&
    status !== 'stopped'
  ) {
    throw new Error('数据库中的 Bot 运行状态不合法')
  }
  if (
    runMode !== 'chat' &&
    runMode !== 'subagent' &&
    runMode !== 'routine_in_chat' &&
    runMode !== 'routine_alongside'
  ) {
    throw new Error('数据库中的 Bot 运行模式不合法')
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    runMode,
    subagentLabel: row.subagent_label,
    routineId: row.routine_id,
    status,
    skillVersions: skillVersionsOf(row.config_snapshot),
    failureKind: row.failure_kind,
    failureMessage: row.failure_message,
    turns: row.turns,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
  }
}
