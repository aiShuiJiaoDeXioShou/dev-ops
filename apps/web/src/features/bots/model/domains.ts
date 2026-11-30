import type { BotView } from '../api/queries'

export type BotPlatformDomain = BotView['enabledDomains'][number]
export type BotThinkingLevel = BotView['thinkingLevel']
export type BotApprovalMode = BotView['approvalMode']

/** 平台白名单工具域的中文名称与说明，与后端 7 个核心领域一一对应。 */
export const BOT_PLATFORM_DOMAINS: ReadonlyArray<{
  key: BotPlatformDomain
  label: string
  description: string
}> = [
  { key: 'projects', label: '项目', description: '查询项目概况、服务与成员' },
  { key: 'requirements', label: '需求', description: '查询、创建、更新与流转需求' },
  { key: 'bugs', label: '缺陷', description: '查询、创建、修复与回归 Bug' },
  { key: 'code', label: '代码与 PR', description: '查询仓库、分支、提交与 PR' },
  { key: 'pipeline', label: '流水线', description: '查看工作流、日志与触发构建' },
  { key: 'delivery', label: '交付', description: '查询交付报告与发布记录' },
  { key: 'knowledge', label: '技能与知识', description: '检索团队 Skills 与知识说明' },
]

/** 默认开启的全部平台能力域。 */
export const DEFAULT_BOT_PLATFORM_DOMAINS: BotPlatformDomain[] = BOT_PLATFORM_DOMAINS.map((item) => item.key)

/** 模型推理深度枚举展示文案。 */
export const BOT_THINKING_LEVELS: ReadonlyArray<{ key: BotThinkingLevel; label: string }> = [
  { key: 'off', label: '关闭' },
  { key: 'minimal', label: '极简' },
  { key: 'low', label: '低' },
  { key: 'medium', label: '中（推荐）' },
  { key: 'high', label: '高' },
  { key: 'xhigh', label: '极高' },
]

/** 写工具审批模式展示文案。 */
export const BOT_APPROVAL_MODES: ReadonlyArray<{ key: BotApprovalMode; label: string; description: string }> = [
  { key: 'ask', label: '写操作需审批', description: '只读工具自动执行，写操作在会话内弹出审批卡片确认' },
  { key: 'never', label: '自动执行', description: '写操作跳过人工确认直接执行（仍受用户权限与白名单约束）' },
]

/** 自动化任务支持的 DevOps 平台事件标签。 */
export const BOT_ROUTINE_EVENTS: ReadonlyArray<{
  key: 'pipeline.run.failed' | 'pipeline.run.succeeded' | 'bug.created' | 'requirement.submitted_for_test'
  label: string
}> = [
  { key: 'pipeline.run.failed', label: '流水线运行失败' },
  { key: 'pipeline.run.succeeded', label: '流水线运行成功' },
  { key: 'bug.created', label: '新建 Bug' },
  { key: 'requirement.submitted_for_test', label: '需求提测' },
]

/** 按英文领域标识返回中文展示名，兼容内置核心工具和 MCP 域。 */
export function botDomainLabel(domain: string): string {
  const matched = BOT_PLATFORM_DOMAINS.find((item) => item.key === domain)
  if (matched) return matched.label
  switch (domain) {
    case 'core':
      return '内置工具'
    case 'memory':
      return '长期记忆'
    case 'subagent':
      return '后台子任务'
    case 'routine':
      return '自动化任务'
    case 'web':
      return '网络检索'
    case 'mcp':
      return 'MCP'
    default:
      return domain
  }
}

/** 按推理级别返回中文标签。 */
export function botThinkingLabel(level: BotThinkingLevel): string {
  return BOT_THINKING_LEVELS.find((item) => item.key === level)?.label ?? level
}

/** 按审批模式返回中文标签。 */
export function botApprovalModeLabel(mode: BotApprovalMode): string {
  return BOT_APPROVAL_MODES.find((item) => item.key === mode)?.label ?? mode
}

/** 按事件标识返回中文名称。 */
export function botRoutineEventLabel(eventType: string | null | undefined): string {
  if (!eventType) return '未设置'
  return BOT_ROUTINE_EVENTS.find((item) => item.key === eventType)?.label ?? eventType
}
