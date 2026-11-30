import type { StatusTone } from '@/shared/ui/status-badge'
import type { VerificationCheckStatus, WorkItemStatus, WorkItemType, WorkItemVerification } from './types'

/** 事项类型中文文案映射。 */
export const WORK_ITEM_TYPE_LABELS: Record<WorkItemType, string> = {
  feature: '需求',
  bug: 'Bug',
  chore: '杂项',
}

/** 事项状态中文文案映射。 */
export const WORK_ITEM_STATUS_LABELS: Record<WorkItemStatus, string> = {
  todo: '待办',
  in_progress: '进行中',
  in_review: '待验收',
  done: '已完成',
  cancelled: '已取消',
}

/** 主流程 4 个状态顺序，供进度条渲染。 */
export const WORK_ITEM_MAIN_FLOW: readonly WorkItemStatus[] = ['todo', 'in_progress', 'in_review', 'done']

/** 验证检查项状态中文文案映射。 */
export const CHECK_STATUS_LABELS: Record<VerificationCheckStatus, string> = {
  passed: '通过',
  failed: '失败',
  skipped: '未执行',
}

/** 验证轮次裁决状态中文文案映射。 */
export const VERDICT_LABELS: Record<WorkItemVerification['verdict'], string> = {
  pending: '待验收',
  approved: '已通过',
  rejected: '已打回',
}

/**
 * 将事项状态映射为共享 StatusBadge 色调。
 * @param status 事项业务状态。
 * @returns 语义色调，不依赖硬编码色值。
 */
export function workItemStatusTone(status: string): StatusTone {
  switch (status) {
    case 'in_progress':
      return 'info'
    case 'in_review':
      return 'warning'
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

/**
 * 将验证裁决状态映射为共享 StatusBadge 色调。
 * @param verdict 验证轮次裁决状态。
 * @returns 语义色调。
 */
export function verdictTone(verdict: WorkItemVerification['verdict']): StatusTone {
  switch (verdict) {
    case 'approved':
      return 'success'
    case 'rejected':
      return 'danger'
    default:
      return 'warning'
  }
}

/**
 * 将检查项执行状态映射为共享 StatusBadge 色调。
 * @param status 检查项状态。
 * @returns 语义色调。
 */
export function checkStatusTone(status: VerificationCheckStatus): StatusTone {
  switch (status) {
    case 'passed':
      return 'success'
    case 'failed':
      return 'danger'
    default:
      return 'neutral'
  }
}
