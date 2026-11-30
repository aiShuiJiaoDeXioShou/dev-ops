import type { AttachmentSummary } from '../attachments/attachments.view.ts'
import { ownerRefOf, type OwnerRef } from '../identity/identity.display.ts'
import type { WorkItemRow, WorkItemVerificationRow } from './work-items.repository.ts'
import { toVerificationVerdict, toWorkItemStatus, toWorkItemType } from './work-items.rules.ts'
import type {
  LinkedCodeReferenceView,
  LinkedWorkItemView,
  WorkItemDetail,
  WorkItemEvidenceSummary,
  WorkItemListItem,
  WorkItemVerificationView,
} from './work-items.types.ts'

function fallbackOwner(userId: string, refs: Map<string, OwnerRef>): OwnerRef {
  return ownerRefOf(userId, refs) ?? { userId, name: '已移除成员', status: 'missing', available: false }
}

/**
 * 将事项数据行映射为列表项视图。
 * @param input 事项行、成员引用映射与证据统计摘要。
 * @returns 列表展示所需的稳定结构。
 */
export function toWorkItemListItem(input: {
  row: WorkItemRow
  refs: Map<string, OwnerRef>
  evidence: WorkItemEvidenceSummary
}): WorkItemListItem {
  const { row, refs, evidence } = input
  return {
    id: row.id,
    projectId: row.project_id,
    number: row.number,
    type: toWorkItemType(row.type),
    title: row.title,
    status: toWorkItemStatus(row.status),
    assignee: ownerRefOf(row.assignee_user_id, refs),
    evidence,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

/**
 * 将验证记录行映射为接口视图，并按 attachmentIds 绑定对应的已上传附件摘要。
 * @param row 验证记录数据库行。
 * @param refs 团队成员展示映射。
 * @param attachmentsById 当前事项已绑定的附件索引。
 * @returns 验收记录视图。
 */
export function toWorkItemVerificationView(
  row: WorkItemVerificationRow,
  refs: Map<string, OwnerRef>,
  attachmentsById: Map<string, AttachmentSummary>,
): WorkItemVerificationView {
  const attachments: AttachmentSummary[] = []
  for (const attachmentId of row.attachment_ids) {
    const item = attachmentsById.get(attachmentId)
    if (item) attachments.push(item)
  }
  return {
    id: row.id,
    round: row.round,
    summary: row.summary,
    commits: row.commits,
    diffStat: row.diff_stat,
    checks: row.checks,
    attachments,
    verdict: toVerificationVerdict(row.verdict),
    reviewNote: row.review_note,
    submittedBy: fallbackOwner(row.submitted_by_user_id, refs),
    reviewedBy: row.reviewed_by_user_id ? fallbackOwner(row.reviewed_by_user_id, refs) : null,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  }
}

/**
 * 将事项行及关联数据组合为详情视图。
 * @param input 事项主行、附件、验收记录、关联事项、代码引用与成员引用。
 * @returns 完整的事项详情响应结构。
 */
export function toWorkItemDetail(input: {
  row: WorkItemRow
  attachments: AttachmentSummary[]
  verifications: WorkItemVerificationRow[]
  linkedItems: LinkedWorkItemView[]
  linkedCodeReferences: LinkedCodeReferenceView[]
  refs: Map<string, OwnerRef>
}): WorkItemDetail {
  const { row, attachments, verifications, linkedItems, linkedCodeReferences, refs } = input
  const attachmentsById = new Map(attachments.map((item) => [item.id, item]))
  const verificationViews = verifications.map((item) => toWorkItemVerificationView(item, refs, attachmentsById))
  const screenshotCount = attachments.filter(
    (item) => item.stage === 'verification' || item.kind === 'screenshot' || item.kind === 'video',
  ).length
  const evidence: WorkItemEvidenceSummary = {
    verificationCount: verificationViews.length,
    latestVerdict: verificationViews[0]?.verdict ?? null,
    screenshotCount,
    codeReferenceCount: linkedCodeReferences.length,
    checklistTotal: row.checklist.length,
    checklistDone: row.checklist.filter((item) => item.done).length,
  }
  return {
    ...toWorkItemListItem({ row, refs, evidence }),
    teamId: row.team_id,
    descriptionMarkdown: row.description_markdown,
    checklist: row.checklist,
    attachments,
    verifications: verificationViews,
    linkedItems,
    linkedCodeReferences,
    createdByUserId: row.created_by_user_id,
  }
}
