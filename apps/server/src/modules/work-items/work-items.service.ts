import { randomUUID } from 'node:crypto'
import type { Database } from '../../platform/database/client.ts'
import { isUniqueViolation } from '../../platform/database/errors.ts'
import { ApiError } from '../../platform/http/errors.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { findIdempotency, recordIdempotency, requestHash } from '../../platform/http/idempotency.ts'
import { validatePage } from '../../platform/http/pagination.ts'
import type { AttachmentBindingUseCases } from '../attachments/attachments.binding.ts'
import type { AttachmentStage } from '../attachments/attachments.tables.ts'
import { emitBotPlatformEvent } from '../bots/bots.events.ts'
import {
  addComment,
  appendActivity,
  listActivities,
  listComments,
  type ActivityView,
  type CommentView,
  type PageResult,
} from '../collaboration/collaboration.service.ts'
import { loadOwnerRefs } from '../identity/identity.display.ts'
import { isActiveTeamMember } from '../identity/identity.repository.ts'
import { requireTeamMember, type SessionUser } from '../identity/identity.session.ts'
import { getProjectContext, lockProjectForWrite } from '../projects/projects.access.ts'
import {
  countOpenWorkItemsByProjects,
  countWorkItemFacets,
  deleteWorkItemLink,
  findLinkedWorkItems,
  findWorkItemById,
  findWorkItemEvidenceStats,
  findWorkItemSummaries,
  findWorkItemSummaryById,
  findWorkItems,
  insertWorkItem,
  insertWorkItemLink,
  insertWorkItemVerification,
  listWorkItemVerifications,
  lockWorkItem,
  nextVerificationRound,
  nextWorkItemNumber,
  reviewLatestPendingVerification,
  updateWorkItemRow,
  type WorkItemRow,
} from './work-items.repository.ts'
import {
  canonicalLinkPair,
  normalizeWorkItemTitle,
  optionalText,
  requiredText,
  validateChecklist,
  validateVerificationChecks,
  validateVerificationCommits,
  validateWorkItemStatus,
  validateWorkItemType,
  type VerificationCheck,
  type VerificationCommit,
  type WorkItemChecklistItem,
  type WorkItemStatus,
  type WorkItemType,
} from './work-items.rules.ts'
import type { WorkItemCodeReferenceReader, WorkItemDetail } from './work-items.types.ts'
import { toWorkItemDetail, toWorkItemListItem, toWorkItemVerificationView } from './work-items.view.ts'

export interface WorkItemsServiceDeps {
  db: Database
  codeReferences?: WorkItemCodeReferenceReader
  /** 附件绑定、解绑与列表用例；由 bootstrap 注入策略。 */
  attachmentBinding: AttachmentBindingUseCases
}

/**
 * 创建统一事项服务，承载需求、缺陷与杂项的极简生命周期、验证记录与协作能力。
 * @param deps 数据库连接、代码引用读取端口与附件绑定用例。
 * @returns 事项列表、详情、状态流转、验证提交、验收评审及评论活动用例。
 */
export function createWorkItemsService(deps: WorkItemsServiceDeps) {
  const { db, attachmentBinding } = deps

  async function requireProjectAccess(actor: SessionUser, projectId: string) {
    const project = await getProjectContext(db, projectId)
    if (!project) throw new ApiError(ERROR_CODES.NOT_FOUND, '项目不存在')
    await requireTeamMember(db, actor.id, project.teamId)
    return project
  }

  async function requireProjectWrite(actor: SessionUser, projectId: string) {
    const project = await requireProjectAccess(actor, projectId)
    await requireTeamMember(db, actor.id, project.teamId, ['admin', 'developer'])
    return project
  }

  async function requireWorkItem(actor: SessionUser, workItemId: string) {
    const row = await findWorkItemById(db, workItemId)
    if (!row) throw new ApiError(ERROR_CODES.NOT_FOUND, '事项不存在')
    const project = await requireProjectAccess(actor, row.project_id)
    return { row, project }
  }

  async function requireWritableWorkItem(actor: SessionUser, workItemId: string) {
    const { row, project } = await requireWorkItem(actor, workItemId)
    await requireTeamMember(db, actor.id, project.teamId, ['admin', 'developer'])
    return { row, project }
  }

  async function validateAssignee(teamId: string, assigneeUserId: string | null | undefined) {
    if (!assigneeUserId) return
    if (!(await isActiveTeamMember(db, teamId, assigneeUserId))) {
      throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '处理人不是正常团队成员')
    }
  }

  async function toDetail(row: WorkItemRow): Promise<WorkItemDetail> {
    const [attachments, verifications, linkedItems, linkedCodeReferences] = await Promise.all([
      attachmentBinding.listAttachmentsForTarget(db, 'work_item', row.id),
      listWorkItemVerifications(db, row.id),
      findLinkedWorkItems(db, row.id),
      deps.codeReferences ? deps.codeReferences('work_item', row.id) : Promise.resolve([]),
    ])
    const userIds = [
      ...(row.assignee_user_id ? [row.assignee_user_id] : []),
      ...verifications.flatMap((item) => [
        item.submitted_by_user_id,
        ...(item.reviewed_by_user_id ? [item.reviewed_by_user_id] : []),
      ]),
    ]
    const refs = await loadOwnerRefs(db, row.team_id, userIds, { includeImage: true })
    return toWorkItemDetail({
      row,
      attachments,
      verifications,
      linkedItems,
      linkedCodeReferences,
      refs,
    })
  }

  async function listWorkItems(
    actor: SessionUser,
    projectId: string,
    filters: {
      search?: string
      type?: string
      status?: string
      assigneeId?: string
      assigneeUnavailable?: boolean
      page?: number
      pageSize?: number
    },
  ) {
    const project = await requireProjectAccess(actor, projectId)
    const page = filters.page ?? 1
    const pageSize = filters.pageSize ?? 20
    validatePage(page, pageSize)
    const type = filters.type ? validateWorkItemType(filters.type) : undefined
    const status = filters.status ? validateWorkItemStatus(filters.status) : undefined
    const [{ rows, total }, counts] = await Promise.all([
      findWorkItems(db, projectId, {
        search: filters.search?.trim() || undefined,
        type,
        status,
        assigneeId: filters.assigneeId,
        assigneeUnavailable: filters.assigneeUnavailable,
        page,
        pageSize,
      }),
      countWorkItemFacets(db, projectId),
    ])
    const itemIds = rows.map((row) => row.id)
    const assigneeIds = rows.map((row) => row.assignee_user_id).filter((id): id is string => id !== null)
    const [refs, evidenceStats] = await Promise.all([
      loadOwnerRefs(db, project.teamId, assigneeIds, { includeImage: true }),
      findWorkItemEvidenceStats(db, itemIds),
    ])
    const items = rows.map((row) => {
      const stat = evidenceStats.get(row.id) ?? {
        verificationCount: 0,
        latestVerdict: null,
        screenshotCount: 0,
        codeReferenceCount: 0,
      }
      return toWorkItemListItem({
        row,
        refs,
        evidence: {
          ...stat,
          checklistTotal: row.checklist.length,
          checklistDone: row.checklist.filter((entry) => entry.done).length,
        },
      })
    })
    return { items, counts, page, pageSize, total }
  }

  async function createWorkItem(
    actor: SessionUser,
    projectId: string,
    input: {
      type?: WorkItemType
      title: string
      descriptionMarkdown?: string | null
      status?: 'todo' | 'in_progress'
      assigneeUserId?: string | null
      checklist?: WorkItemChecklistItem[]
      attachmentIds?: string[]
      linkedItemIds?: string[]
    },
  ): Promise<WorkItemDetail> {
    const project = await requireProjectWrite(actor, projectId)
    const type = validateWorkItemType(input.type ?? 'feature')
    const title = normalizeWorkItemTitle(input.title)
    const descriptionMarkdown = optionalText(input.descriptionMarkdown, '事项说明', 100_000)
    const status: WorkItemStatus = input.status === 'in_progress' ? 'in_progress' : 'todo'
    const assigneeUserId =
      input.assigneeUserId === undefined ? (status === 'in_progress' ? actor.id : null) : input.assigneeUserId
    await validateAssignee(project.teamId, assigneeUserId)
    const checklist = validateChecklist(input.checklist ?? [])
    const attachmentIds = [...new Set(input.attachmentIds ?? [])]
    const linkedItemIds = [...new Set(input.linkedItemIds ?? [])]
    if (linkedItemIds.length > 0) {
      const targets = await findWorkItemSummaries(db, linkedItemIds)
      if (targets.length !== linkedItemIds.length || targets.some((item) => item.projectId !== projectId)) {
        throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '只能关联同项目事项')
      }
    }
    const workItemId = randomUUID()
    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, projectId)
      const number = await nextWorkItemNumber(tx, projectId)
      const created = await insertWorkItem(tx, {
        id: workItemId,
        teamId: project.teamId,
        projectId,
        number,
        type,
        title,
        descriptionMarkdown,
        status,
        assigneeUserId,
        checklist,
        createdByUserId: actor.id,
      })
      for (const targetId of linkedItemIds) {
        const [sourceItemId, targetItemId] = canonicalLinkPair(workItemId, targetId)
        await insertWorkItemLink(tx, {
          id: randomUUID(),
          teamId: project.teamId,
          projectId,
          sourceItemId,
          targetItemId,
          createdByUserId: actor.id,
        })
      }
      if (attachmentIds.length > 0) {
        await attachmentBinding.bindAttachments(tx, {
          teamId: project.teamId,
          projectId,
          targetType: 'work_item',
          targetId: workItemId,
          attachmentIds,
          stage: 'context',
          actor: { userId: actor.id },
        })
      }
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId,
        entityType: 'work_item',
        entityId: workItemId,
        action: 'work_item_created',
        actorUserId: actor.id,
        changes: { type, status },
      })
      return created
    })
    if (row.type === 'bug') {
      await emitBotPlatformEvent(db, {
        teamId: project.teamId,
        projectId,
        eventType: 'bug.created',
        summary: `项目新建缺陷 #${row.number}：${row.title}`,
        payload: { workItemId: row.id, number: row.number, title: row.title, projectId },
      })
    }
    return toDetail(row)
  }

  async function getWorkItem(actor: SessionUser, workItemId: string): Promise<WorkItemDetail> {
    const { row } = await requireWorkItem(actor, workItemId)
    return toDetail(row)
  }

  async function updateWorkItem(
    actor: SessionUser,
    workItemId: string,
    input: {
      version: number
      type?: WorkItemType
      title?: string
      descriptionMarkdown?: string | null
      assigneeUserId?: string | null
      checklist?: WorkItemChecklistItem[]
      attachmentIds?: string[]
      addAttachmentIds?: string[]
      addAttachmentStage?: AttachmentStage
    },
  ): Promise<WorkItemDetail> {
    if (!Number.isSafeInteger(input.version) || input.version < 1) {
      throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '版本参数不合法')
    }
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    const type = input.type === undefined ? undefined : validateWorkItemType(input.type)
    const title = input.title === undefined ? undefined : normalizeWorkItemTitle(input.title)
    const descriptionMarkdown =
      input.descriptionMarkdown === undefined ? undefined : optionalText(input.descriptionMarkdown, '事项说明', 100_000)
    const checklist = input.checklist === undefined ? undefined : validateChecklist(input.checklist)
    if (input.assigneeUserId !== undefined) await validateAssignee(project.teamId, input.assigneeUserId)

    const changes: Record<string, unknown> = {}
    if (type !== undefined && type !== current.type) changes.type = [current.type, type]
    if (title !== undefined && title !== current.title) changes.title = [current.title, title]
    if (descriptionMarkdown !== undefined && descriptionMarkdown !== current.description_markdown) {
      changes.descriptionUpdated = true
    }
    if (input.assigneeUserId !== undefined && input.assigneeUserId !== current.assignee_user_id) {
      changes.assignee = [current.assignee_user_id, input.assigneeUserId]
    }
    if (checklist !== undefined) {
      changes.checklist = { total: checklist.length, done: checklist.filter((item) => item.done).length }
    }

    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      const updated = await updateWorkItemRow(tx, workItemId, input.version, {
        type,
        title,
        descriptionMarkdown,
        assigneeUserId: input.assigneeUserId,
        checklist,
      })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')

      // 全量更新背景/设计稿类附件时自动保留已绑定的验证阶段截图，避免编辑正文误删测试证据。
      if (input.attachmentIds !== undefined) {
        const currentAttachments = await attachmentBinding.listAttachmentsForTarget(tx, 'work_item', workItemId)
        const preservedVerificationIds = currentAttachments
          .filter((item) => item.stage === 'verification')
          .map((item) => item.id)
        const desiredContextIds = [...new Set(input.attachmentIds)]
        const keepIds = [...new Set([...preservedVerificationIds, ...desiredContextIds])]
        const currentIds = new Set(currentAttachments.map((item) => item.id))
        const newlyBoundIds = desiredContextIds.filter((id) => !currentIds.has(id))
        await attachmentBinding.unbindAttachments(tx, {
          teamId: project.teamId,
          projectId: project.id,
          targetType: 'work_item',
          targetId: workItemId,
          keepAttachmentIds: keepIds,
          actor: { userId: actor.id },
        })
        if (newlyBoundIds.length > 0) {
          await attachmentBinding.bindAttachments(tx, {
            teamId: project.teamId,
            projectId: project.id,
            targetType: 'work_item',
            targetId: workItemId,
            attachmentIds: newlyBoundIds,
            stage: 'context',
            actor: { userId: actor.id },
          })
        }
      }

      if (input.addAttachmentIds && input.addAttachmentIds.length > 0) {
        await attachmentBinding.bindAttachments(tx, {
          teamId: project.teamId,
          projectId: project.id,
          targetType: 'work_item',
          targetId: workItemId,
          attachmentIds: [...new Set(input.addAttachmentIds)],
          stage: input.addAttachmentStage ?? 'context',
          actor: { userId: actor.id },
        })
      }

      if (Object.keys(changes).length > 0) {
        await appendActivity(tx, {
          teamId: project.teamId,
          projectId: project.id,
          entityType: 'work_item',
          entityId: workItemId,
          action: 'work_item_updated',
          actorUserId: actor.id,
          changes,
        })
      }
      return updated
    })
    return toDetail(row)
  }

  async function startWorkItem(actor: SessionUser, workItemId: string, input: { version: number }) {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (current.status !== 'todo') {
      throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '只有待办事项可以开始处理')
    }
    const assigneeUserId = current.assignee_user_id ?? actor.id
    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      const updated = await updateWorkItemRow(tx, workItemId, input.version, {
        status: 'in_progress',
        assigneeUserId,
      })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: 'work_item_started',
        actorUserId: actor.id,
        changes: { assigneeUserId },
      })
      return updated
    })
    return toDetail(row)
  }

  async function submitVerification(
    actor: SessionUser,
    workItemId: string,
    input: {
      version: number
      summary: string
      commits?: VerificationCommit[]
      diffStat?: string | null
      checks?: VerificationCheck[]
      attachmentIds?: string[]
      draft?: boolean
      idempotencyKey?: string
    },
  ) {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    const scope = 'work-item.submit'
    if (input.idempotencyKey) {
      const existing = await findIdempotency(db, {
        teamId: project.teamId,
        actorUserId: actor.id,
        scope,
        key: input.idempotencyKey,
      })
      if (existing) throw new ApiError(ERROR_CODES.IDEMPOTENCY_CONFLICT, '请求已处理，请刷新后查看结果')
    }
    if (current.status === 'done' || current.status === 'cancelled') {
      throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '已完结或已取消的事项请先重开后再提交验收')
    }
    const summary = requiredText(input.summary, '改动与验证说明', 4_000)
    const commits = validateVerificationCommits(input.commits ?? [])
    const diffStat = optionalText(input.diffStat, '改动统计', 2_000)
    const checks = validateVerificationChecks(input.checks ?? [])
    const attachmentIds = [...new Set(input.attachmentIds ?? [])]
    const isDraft = input.draft === true
    const nextStatus: WorkItemStatus = isDraft
      ? current.status === 'todo'
        ? 'in_progress'
        : (current.status as WorkItemStatus)
      : 'in_review'
    const assigneeUserId = current.assignee_user_id ?? actor.id
    const verificationId = randomUUID()

    const result = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      if (input.idempotencyKey) {
        await recordIdempotency(tx, {
          teamId: project.teamId,
          actorUserId: actor.id,
          scope,
          key: input.idempotencyKey,
          hash: requestHash({ workItemId, input }),
          responseEntityType: 'work_item_verification',
          responseEntityId: verificationId,
        })
      }
      if (attachmentIds.length > 0) {
        const existingAttachments = await attachmentBinding.listAttachmentsForTarget(tx, 'work_item', workItemId)
        const existingIds = new Set(existingAttachments.map((item) => item.id))
        const newlyBoundIds = attachmentIds.filter((id) => !existingIds.has(id))
        if (newlyBoundIds.length > 0) {
          await attachmentBinding.bindAttachments(tx, {
            teamId: project.teamId,
            projectId: project.id,
            targetType: 'work_item',
            targetId: workItemId,
            attachmentIds: newlyBoundIds,
            stage: 'verification',
            actor: { userId: actor.id },
          })
        }
      }
      const round = await nextVerificationRound(tx, workItemId)
      const verification = await insertWorkItemVerification(tx, {
        id: verificationId,
        teamId: project.teamId,
        projectId: project.id,
        workItemId,
        round,
        summary,
        commits,
        diffStat,
        checks,
        attachmentIds,
        submittedByUserId: actor.id,
      })
      const updated = await updateWorkItemRow(tx, workItemId, input.version, {
        status: nextStatus,
        assigneeUserId,
      })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      const activity = await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: isDraft ? 'work_item_progress_recorded' : 'work_item_submitted',
        actorUserId: actor.id,
        note: summary,
        changes: {
          round,
          commitCount: commits.length,
          checkCount: checks.length,
          attachmentCount: attachmentIds.length,
          draft: isDraft,
        },
      })
      return { updated, verification, activityId: activity.id }
    })

    if (!isDraft && result.updated.type === 'feature') {
      await emitBotPlatformEvent(db, {
        teamId: project.teamId,
        projectId: project.id,
        eventType: 'requirement.submitted_for_test',
        summary: `需求 #${result.updated.number}「${result.updated.title}」已提交验收`,
        payload: {
          workItemId,
          number: result.updated.number,
          title: result.updated.title,
          verificationId: result.verification.id,
          summary,
        },
      })
    }

    const item = await toDetail(result.updated)
    const attachmentsById = new Map(item.attachments.map((attachment) => [attachment.id, attachment]))
    const refs = await loadOwnerRefs(db, project.teamId, [result.verification.submitted_by_user_id], {
      includeImage: true,
    })
    return {
      item,
      verification: toWorkItemVerificationView(result.verification, refs, attachmentsById),
      activityId: result.activityId,
    }
  }

  async function reviewWorkItem(
    actor: SessionUser,
    workItemId: string,
    input: { version: number; decision: 'approve' | 'reject'; note?: string | null },
  ): Promise<WorkItemDetail> {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (input.decision === 'approve') {
      if (current.status !== 'in_review' && current.status !== 'in_progress') {
        throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '只有进行中或待验收事项可以标记通过')
      }
    } else if (current.status !== 'in_review') {
      throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '只有待验收事项可以打回修改')
    }
    const note =
      input.decision === 'reject'
        ? requiredText(input.note ?? '', '打回意见', 2_000)
        : optionalText(input.note, '验收备注', 2_000)

    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      await reviewLatestPendingVerification(tx, workItemId, {
        verdict: input.decision === 'approve' ? 'approved' : 'rejected',
        reviewNote: note,
        reviewedByUserId: actor.id,
      })
      const updated = await updateWorkItemRow(tx, workItemId, input.version, {
        status: input.decision === 'approve' ? 'done' : 'in_progress',
      })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: input.decision === 'approve' ? 'work_item_approved' : 'work_item_rejected',
        actorUserId: actor.id,
        ...(note ? { [input.decision === 'approve' ? 'note' : 'reason']: note } : {}),
      })
      return updated
    })
    return toDetail(row)
  }

  async function reopenWorkItem(
    actor: SessionUser,
    workItemId: string,
    input: { version: number; reason?: string | null },
  ): Promise<WorkItemDetail> {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (current.status !== 'done' && current.status !== 'in_review') {
      throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '只有已完成或待验收事项可以重新打开')
    }
    const reason = optionalText(input.reason, '重开原因', 2_000)
    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      const updated = await updateWorkItemRow(tx, workItemId, input.version, { status: 'in_progress' })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: 'work_item_reopened',
        actorUserId: actor.id,
        ...(reason ? { reason } : {}),
      })
      return updated
    })
    return toDetail(row)
  }

  async function cancelWorkItem(
    actor: SessionUser,
    workItemId: string,
    input: { version: number; reason?: string | null },
  ): Promise<WorkItemDetail> {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (current.status === 'cancelled') {
      throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '事项已处于取消状态')
    }
    const reason = optionalText(input.reason, '取消原因', 2_000)
    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      const updated = await updateWorkItemRow(tx, workItemId, input.version, { status: 'cancelled' })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: 'work_item_cancelled',
        actorUserId: actor.id,
        ...(reason ? { reason } : {}),
      })
      return updated
    })
    return toDetail(row)
  }

  async function restoreWorkItem(
    actor: SessionUser,
    workItemId: string,
    input: { version: number; reason?: string | null },
  ): Promise<WorkItemDetail> {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (current.status !== 'cancelled') {
      throw new ApiError(ERROR_CODES.INVALID_TRANSITION, '只有已取消事项可以恢复')
    }
    const reason = optionalText(input.reason, '恢复原因', 2_000)
    const row = await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      await lockWorkItem(tx, workItemId)
      const updated = await updateWorkItemRow(tx, workItemId, input.version, { status: 'todo' })
      if (!updated) throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: 'work_item_restored',
        actorUserId: actor.id,
        ...(reason ? { reason } : {}),
      })
      return updated
    })
    return toDetail(row)
  }

  async function linkWorkItem(
    actor: SessionUser,
    workItemId: string,
    input: { targetItemId: string; version: number },
  ): Promise<WorkItemDetail> {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (input.version !== current.version) {
      throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
    }
    const target = await findWorkItemSummaryById(db, input.targetItemId)
    if (!target || target.projectId !== current.project_id) {
      throw new ApiError(ERROR_CODES.PRECONDITION_FAILED, '只能关联同项目事项')
    }
    const [sourceItemId, targetItemId] = canonicalLinkPair(workItemId, input.targetItemId)
    try {
      await db.transaction(async (tx) => {
        await lockProjectForWrite(tx, project.id)
        const locked = await lockWorkItem(tx, workItemId)
        if (locked?.version !== input.version) {
          throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
        }
        await insertWorkItemLink(tx, {
          id: randomUUID(),
          teamId: project.teamId,
          projectId: project.id,
          sourceItemId,
          targetItemId,
          createdByUserId: actor.id,
        })
        await appendActivity(tx, {
          teamId: project.teamId,
          projectId: project.id,
          entityType: 'work_item',
          entityId: workItemId,
          action: 'work_item_linked',
          actorUserId: actor.id,
          changes: { targetItemId: input.targetItemId },
        })
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiError(ERROR_CODES.DUPLICATE_RELATION, '事项已关联')
      throw error
    }
    const refreshed = await findWorkItemById(db, workItemId)
    if (!refreshed) throw new ApiError(ERROR_CODES.NOT_FOUND, '事项不存在')
    return toDetail(refreshed)
  }

  async function unlinkWorkItem(
    actor: SessionUser,
    workItemId: string,
    targetId: string,
    input: { version: number },
  ): Promise<WorkItemDetail> {
    const { row: current, project } = await requireWritableWorkItem(actor, workItemId)
    if (input.version !== current.version) {
      throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
    }
    const [sourceItemId, targetItemId] = canonicalLinkPair(workItemId, targetId)
    await db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      const locked = await lockWorkItem(tx, workItemId)
      if (locked?.version !== input.version) {
        throw new ApiError(ERROR_CODES.VERSION_CONFLICT, '事项已被更新，请刷新后重试')
      }
      if (!(await deleteWorkItemLink(tx, sourceItemId, targetItemId))) {
        throw new ApiError(ERROR_CODES.NOT_FOUND, '关联不存在')
      }
      await appendActivity(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        action: 'work_item_unlinked',
        actorUserId: actor.id,
        changes: { targetItemId: targetId },
      })
    })
    const refreshed = await findWorkItemById(db, workItemId)
    if (!refreshed) throw new ApiError(ERROR_CODES.NOT_FOUND, '事项不存在')
    return toDetail(refreshed)
  }

  async function addWorkItemComment(actor: SessionUser, workItemId: string, bodyMarkdown: string) {
    const { project } = await requireWritableWorkItem(actor, workItemId)
    return db.transaction(async (tx) => {
      await lockProjectForWrite(tx, project.id)
      return addComment(tx, {
        teamId: project.teamId,
        projectId: project.id,
        entityType: 'work_item',
        entityId: workItemId,
        authorUserId: actor.id,
        bodyMarkdown,
      })
    })
  }

  async function listWorkItemComments(
    actor: SessionUser,
    workItemId: string,
    page: number,
    pageSize: number,
  ): Promise<PageResult<CommentView>> {
    await requireWorkItem(actor, workItemId)
    return listComments(db, 'work_item', workItemId, page, pageSize)
  }

  async function listWorkItemActivities(
    actor: SessionUser,
    workItemId: string,
    page: number,
    pageSize: number,
  ): Promise<PageResult<ActivityView>> {
    await requireWorkItem(actor, workItemId)
    return listActivities(db, 'work_item', workItemId, page, pageSize)
  }

  async function countOpenByProjects(projectIds: string[]) {
    return countOpenWorkItemsByProjects(db, projectIds)
  }

  return {
    listWorkItems,
    createWorkItem,
    getWorkItem,
    updateWorkItem,
    startWorkItem,
    submitVerification,
    reviewWorkItem,
    reopenWorkItem,
    cancelWorkItem,
    restoreWorkItem,
    linkWorkItem,
    unlinkWorkItem,
    addComment: addWorkItemComment,
    listComments: listWorkItemComments,
    listActivities: listWorkItemActivities,
    countOpenByProjects,
  }
}

export type WorkItemsService = ReturnType<typeof createWorkItemsService>
