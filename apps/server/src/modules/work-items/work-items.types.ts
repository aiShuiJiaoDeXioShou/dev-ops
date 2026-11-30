import type { AttachmentSummary } from '../attachments/attachments.view.ts'
import type { OwnerRef } from '../identity/identity.display.ts'
import type {
  VerificationCheck,
  VerificationCommit,
  VerificationVerdict,
  WorkItemChecklistItem,
  WorkItemStatus,
  WorkItemType,
} from './work-items.rules.ts'

/** 事项最小摘要读模型：跨模块引用（代码、构建、远端写）使用。 */
export interface WorkItemSummary {
  id: string
  number: number
  type: WorkItemType
  title: string
  status: WorkItemStatus
  projectId: string
  teamId: string
}

/** 事项列表中的证据计数摘要，用于列表页一眼识别截图、提交与验收状态。 */
export interface WorkItemEvidenceSummary {
  verificationCount: number
  latestVerdict: VerificationVerdict | null
  screenshotCount: number
  codeReferenceCount: number
  checklistTotal: number
  checklistDone: number
}

/** 事项列表项。 */
export interface WorkItemListItem {
  id: string
  projectId: string
  number: number
  type: WorkItemType
  title: string
  status: WorkItemStatus
  assignee: OwnerRef | null
  evidence: WorkItemEvidenceSummary
  version: number
  createdAt: string
  updatedAt: string
}

/** 项目事项列表的状态与类型统计，驱动筛选栏徽标计数。 */
export interface WorkItemListCounts {
  all: number
  feature: number
  bug: number
  chore: number
  todo: number
  inProgress: number
  inReview: number
  done: number
  cancelled: number
}

/** 关联事项摘要视图。 */
export interface LinkedWorkItemView {
  id: string
  number: number
  type: WorkItemType
  title: string
  status: WorkItemStatus
}

/** 关联代码引用视图。 */
export interface LinkedCodeReferenceView {
  id: string
  repositoryId: string
  targetType: string
  targetId: string
  objectType: string
  remoteId: string
  title: string | null
  state: string | null
  url: string | null
  lastCheckStatus: string
  lastErrorCode: string | null
  lastCheckedAt: string | null
}

/** 单轮验收/交付记录视图。 */
export interface WorkItemVerificationView {
  id: string
  round: number
  summary: string
  commits: VerificationCommit[]
  diffStat: string | null
  checks: VerificationCheck[]
  attachments: AttachmentSummary[]
  verdict: VerificationVerdict
  reviewNote: string | null
  submittedBy: OwnerRef
  reviewedBy: OwnerRef | null
  reviewedAt: string | null
  createdAt: string
}

/** 事项详情视图。 */
export interface WorkItemDetail extends WorkItemListItem {
  teamId: string
  descriptionMarkdown: string | null
  checklist: WorkItemChecklistItem[]
  attachments: AttachmentSummary[]
  verifications: WorkItemVerificationView[]
  linkedItems: LinkedWorkItemView[]
  linkedCodeReferences: LinkedCodeReferenceView[]
  createdByUserId: string
}

/** 事项关联代码引用读取端口。 */
export type WorkItemCodeReferenceReader = (
  targetType: 'work_item',
  targetId: string,
) => Promise<LinkedCodeReferenceView[]>
