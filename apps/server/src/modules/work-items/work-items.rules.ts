import { ApiError } from '../../platform/http/errors.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'

/** 事项类型：feature 为需求，bug 为缺陷，chore 为杂项/技术改进。 */
export type WorkItemType = 'feature' | 'bug' | 'chore'
/** 事项状态：待办 → 进行中 → 待验收 → 已完成，另有已取消归档态。 */
export type WorkItemStatus = 'todo' | 'in_progress' | 'in_review' | 'done' | 'cancelled'
/** 验收记录结论。 */
export type VerificationVerdict = 'pending' | 'approved' | 'rejected'
/** 单条自动化或手工检查结果。 */
export type VerificationCheckStatus = 'passed' | 'failed' | 'skipped'

/** 事项轻量待办清单项。 */
export interface WorkItemChecklistItem {
  id: string
  title: string
  done: boolean
}

/** 验证记录中采集的真实 Git 提交摘要。 */
export interface VerificationCommit {
  sha: string
  subject: string
  pushed: boolean
}

/** 验证记录中的单条检查项结果。 */
export interface VerificationCheck {
  name: string
  status: VerificationCheckStatus
  note?: string | null
}

export const WORK_ITEM_TYPES: ReadonlySet<string> = new Set(['feature', 'bug', 'chore'])
export const WORK_ITEM_STATUSES: ReadonlySet<string> = new Set([
  'todo',
  'in_progress',
  'in_review',
  'done',
  'cancelled',
])
export const VERIFICATION_VERDICTS: ReadonlySet<string> = new Set(['pending', 'approved', 'rejected'])
export const VERIFICATION_CHECK_STATUSES: ReadonlySet<string> = new Set(['passed', 'failed', 'skipped'])

const MAX_CHECKLIST_ITEMS = 50
const MAX_VERIFICATION_COMMITS = 100
const MAX_VERIFICATION_CHECKS = 30
const CHECKLIST_ID_PATTERN = /^[a-z0-9_-]{1,36}$/i
const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,64}$/i

/** 归一化事项标题并校验长度。 */
export function normalizeWorkItemTitle(title: string): string {
  const value = title.trim()
  if (value.length === 0 || value.length > 200) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '事项标题长度必须在 1-200 个字符之间')
  }
  return value
}

/** 校验必填文本并去除首尾空白。 */
export function requiredText(value: string, name: string, maxLength = 4_000): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, `${name}长度必须在 1-${maxLength} 个字符之间`)
  }
  return trimmed
}

/** 校验可选文本，空白归一为 null。 */
export function optionalText(value: string | null | undefined, name: string, maxLength = 100_000): string | null {
  if (value === undefined || value === null) return null
  const trimmed = value.trim()
  if (trimmed.length > maxLength) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, `${name}不能超过 ${maxLength} 个字符`)
  }
  return trimmed.length === 0 ? null : trimmed
}

/** 判断字符串是否为合法事项类型。 */
export function isWorkItemType(value: string): value is WorkItemType {
  return WORK_ITEM_TYPES.has(value)
}

/** 校验用户输入的事项类型。 */
export function validateWorkItemType(value: string): WorkItemType {
  if (!isWorkItemType(value)) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '事项类型不合法')
  return value
}

/** 将数据库事项类型收窄为业务类型；不合法说明持久化数据异常。 */
export function toWorkItemType(value: string): WorkItemType {
  if (!isWorkItemType(value)) throw new Error(`数据库事项类型不合法: ${value}`)
  return value
}

/** 判断字符串是否为合法事项状态。 */
export function isWorkItemStatus(value: string): value is WorkItemStatus {
  return WORK_ITEM_STATUSES.has(value)
}

/** 校验用户输入的事项状态。 */
export function validateWorkItemStatus(value: string): WorkItemStatus {
  if (!isWorkItemStatus(value)) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '事项状态不合法')
  return value
}

/** 将数据库事项状态收窄为业务类型；不合法说明持久化数据异常。 */
export function toWorkItemStatus(value: string): WorkItemStatus {
  if (!isWorkItemStatus(value)) throw new Error(`数据库事项状态不合法: ${value}`)
  return value
}

/** 判断字符串是否为合法验收结论。 */
export function isVerificationVerdict(value: string): value is VerificationVerdict {
  return VERIFICATION_VERDICTS.has(value)
}

/** 将数据库验收结论收窄为业务类型；不合法说明持久化数据异常。 */
export function toVerificationVerdict(value: string): VerificationVerdict {
  if (!isVerificationVerdict(value)) throw new Error(`数据库验收结论不合法: ${value}`)
  return value
}

/** 判断字符串是否为合法检查项状态。 */
export function isVerificationCheckStatus(value: string): value is VerificationCheckStatus {
  return VERIFICATION_CHECK_STATUSES.has(value)
}

/**
 * 校验并归一化事项轻量清单。
 * @param items 待保存的清单条目。
 * @returns 清理首尾空白后的清单。
 * @throws 超出上限、ID 非法或重复、标题为空/超长时抛出 VALIDATION_ERROR。
 */
export function validateChecklist(items: WorkItemChecklistItem[]): WorkItemChecklistItem[] {
  if (items.length > MAX_CHECKLIST_ITEMS) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, `待办清单最多包含 ${MAX_CHECKLIST_ITEMS} 项`)
  }
  const seen = new Set<string>()
  return items.map((item) => {
    const id = item.id.trim()
    if (!CHECKLIST_ID_PATTERN.test(id)) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '待办标识不合法')
    }
    if (seen.has(id)) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '待办标识不能重复')
    }
    seen.add(id)
    const title = item.title.trim()
    if (title.length === 0 || title.length > 200) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '待办内容长度必须在 1-200 个字符之间')
    }
    return { id, title, done: Boolean(item.done) }
  })
}

/**
 * 校验验证记录中上报的 Git 提交列表。
 * @param commits 提交摘要列表。
 * @returns 去重并归一化后的提交列表。
 * @throws 超出上限或 SHA/标题非法时抛出 VALIDATION_ERROR。
 */
export function validateVerificationCommits(commits: VerificationCommit[]): VerificationCommit[] {
  if (commits.length > MAX_VERIFICATION_COMMITS) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, `单轮验收最多记录 ${MAX_VERIFICATION_COMMITS} 个提交`)
  }
  const seen = new Set<string>()
  const result: VerificationCommit[] = []
  for (const commit of commits) {
    const sha = commit.sha.trim().toLowerCase()
    if (!COMMIT_SHA_PATTERN.test(sha)) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '提交 SHA 格式不合法')
    }
    if (seen.has(sha)) continue
    seen.add(sha)
    const subject = commit.subject.trim()
    if (subject.length === 0 || subject.length > 300) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '提交说明长度必须在 1-300 个字符之间')
    }
    result.push({ sha, subject, pushed: Boolean(commit.pushed) })
  }
  return result
}

/**
 * 校验验证记录中的检查项列表。
 * @param checks 检查项结果列表。
 * @returns 归一化后的检查项数组。
 * @throws 超出上限、名称或状态不合法时抛出 VALIDATION_ERROR。
 */
export function validateVerificationChecks(checks: VerificationCheck[]): VerificationCheck[] {
  if (checks.length > MAX_VERIFICATION_CHECKS) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, `单轮验收最多记录 ${MAX_VERIFICATION_CHECKS} 条检查项`)
  }
  return checks.map((check) => {
    const name = check.name.trim()
    if (name.length === 0 || name.length > 160) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '检查项名称长度必须在 1-160 个字符之间')
    }
    if (!isVerificationCheckStatus(check.status)) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '检查项状态不合法')
    }
    const note = optionalText(check.note, '检查说明', 1_000)
    return { name, status: check.status, ...(note ? { note } : {}) }
  })
}

/** 将两个事项 ID 按字典序排列，用于对称关联存储。 */
export function canonicalLinkPair(a: string, b: string): [string, string] {
  if (a === b) throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '不能关联事项自身')
  return a < b ? [a, b] : [b, a]
}
