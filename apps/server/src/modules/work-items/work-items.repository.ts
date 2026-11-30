import { and, count, desc, eq, exists, ilike, inArray, isNotNull, max, not, or, sql } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { attachment } from '../attachments/attachments.tables.ts'
import { codeReference } from '../code/code.tables.ts'
import { teamMember } from '../identity/identity.tables.ts'
import {
  toVerificationVerdict,
  toWorkItemStatus,
  toWorkItemType,
  type VerificationCheck,
  type VerificationCommit,
  type VerificationVerdict,
  type WorkItemChecklistItem,
  type WorkItemStatus,
  type WorkItemType,
} from './work-items.rules.ts'
import { workItem, workItemLink, workItemVerification } from './work-items.tables.ts'
import type { LinkedWorkItemView, WorkItemListCounts, WorkItemSummary } from './work-items.types.ts'

type TransactionDatabase = Parameters<Parameters<Database['transaction']>[0]>[0]
export type WorkItemExecutor = Database | TransactionDatabase

export type WorkItemRow = typeof workItem.$inferSelect
export type WorkItemVerificationRow = typeof workItemVerification.$inferSelect

/** 查询单个事项；跨模块读取最小摘要。 */
export async function findWorkItemSummaryById(
  executor: WorkItemExecutor,
  workItemId: string,
): Promise<WorkItemSummary | undefined> {
  const [row] = await executor
    .select({
      id: workItem.id,
      number: workItem.number,
      type: workItem.type,
      title: workItem.title,
      status: workItem.status,
      projectId: workItem.project_id,
      teamId: workItem.team_id,
    })
    .from(workItem)
    .where(eq(workItem.id, workItemId))
    .limit(1)
  if (!row) return undefined
  return {
    ...row,
    type: toWorkItemType(row.type),
    status: toWorkItemStatus(row.status),
  }
}

/** 批量查询事项最小摘要。 */
export async function findWorkItemSummaries(
  executor: WorkItemExecutor,
  workItemIds: string[],
): Promise<WorkItemSummary[]> {
  if (workItemIds.length === 0) return []
  const rows = await executor
    .select({
      id: workItem.id,
      number: workItem.number,
      type: workItem.type,
      title: workItem.title,
      status: workItem.status,
      projectId: workItem.project_id,
      teamId: workItem.team_id,
    })
    .from(workItem)
    .where(inArray(workItem.id, workItemIds))
  return rows.map((row) => ({
    ...row,
    type: toWorkItemType(row.type),
    status: toWorkItemStatus(row.status),
  }))
}

/** 按主键查找事项完整行。 */
export async function findWorkItemById(
  executor: WorkItemExecutor,
  workItemId: string,
): Promise<WorkItemRow | undefined> {
  const [row] = await executor.select().from(workItem).where(eq(workItem.id, workItemId)).limit(1)
  return row
}

/** 按项目与编号查找事项。 */
export async function findWorkItemByNumber(
  executor: WorkItemExecutor,
  projectId: string,
  number: number,
): Promise<WorkItemRow | undefined> {
  const [row] = await executor
    .select()
    .from(workItem)
    .where(and(eq(workItem.project_id, projectId), eq(workItem.number, number)))
    .limit(1)
  return row
}

/** 在事务中锁定事项行，保证并发更新与状态流转串行化。 */
export async function lockWorkItem(tx: TransactionDatabase, workItemId: string): Promise<WorkItemRow | undefined> {
  const [row] = await tx.select().from(workItem).where(eq(workItem.id, workItemId)).for('update')
  return row
}

/** 分配项目内下一个递增事项编号；调用方须先持有项目锁。 */
export async function nextWorkItemNumber(tx: TransactionDatabase, projectId: string): Promise<number> {
  const [row] = await tx
    .select({ maxNumber: max(workItem.number) })
    .from(workItem)
    .where(eq(workItem.project_id, projectId))
  return (row?.maxNumber ?? 0) + 1
}

/** 按项目筛选并分页查询事项列表。 */
export async function findWorkItems(
  db: Database,
  projectId: string,
  filters: {
    search?: string
    type?: WorkItemType
    status?: WorkItemStatus
    assigneeId?: string
    assigneeUnavailable?: boolean
    page: number
    pageSize: number
  },
) {
  const conditions = [eq(workItem.project_id, projectId)]
  if (filters.type) conditions.push(eq(workItem.type, filters.type))
  if (filters.status) conditions.push(eq(workItem.status, filters.status))
  if (filters.assigneeId) conditions.push(eq(workItem.assignee_user_id, filters.assigneeId))
  if (filters.assigneeUnavailable) {
    const activeAssignee = exists(
      db
        .select({ id: teamMember.id })
        .from(teamMember)
        .where(
          and(
            eq(teamMember.team_id, workItem.team_id),
            eq(teamMember.user_id, workItem.assignee_user_id),
            eq(teamMember.status, 'active'),
          ),
        ),
    )
    conditions.push(and(isNotNull(workItem.assignee_user_id), not(activeAssignee))!)
  }
  if (filters.search) {
    const cleaned = filters.search.trim()
    const numberMatch = /^#?(\d+)$/.exec(cleaned)
    const pattern = `%${cleaned}%`
    const textMatch = or(ilike(workItem.title, pattern), ilike(workItem.description_markdown, pattern))
    if (numberMatch) {
      const parsed = Number(numberMatch[1])
      conditions.push(Number.isSafeInteger(parsed) ? or(eq(workItem.number, parsed), textMatch)! : textMatch!)
    } else {
      conditions.push(textMatch!)
    }
  }
  const where = and(...conditions)
  const [rows, [totalRow]] = await Promise.all([
    db
      .select()
      .from(workItem)
      .where(where)
      .orderBy(desc(workItem.updated_at), desc(workItem.id))
      .limit(filters.pageSize)
      .offset((filters.page - 1) * filters.pageSize),
    db.select({ value: count() }).from(workItem).where(where),
  ])
  return { rows, total: totalRow?.value ?? 0 }
}

/** 汇总项目内事项按类型与状态的计数。 */
export async function countWorkItemFacets(db: Database, projectId: string): Promise<WorkItemListCounts> {
  const rows = await db
    .select({ type: workItem.type, status: workItem.status, value: count() })
    .from(workItem)
    .where(eq(workItem.project_id, projectId))
    .groupBy(workItem.type, workItem.status)
  const counts: WorkItemListCounts = {
    all: 0,
    feature: 0,
    bug: 0,
    chore: 0,
    todo: 0,
    inProgress: 0,
    inReview: 0,
    done: 0,
    cancelled: 0,
  }
  for (const row of rows) {
    counts.all += row.value
    if (row.type === 'feature') counts.feature += row.value
    else if (row.type === 'bug') counts.bug += row.value
    else if (row.type === 'chore') counts.chore += row.value
    if (row.status === 'todo') counts.todo += row.value
    else if (row.status === 'in_progress') counts.inProgress += row.value
    else if (row.status === 'in_review') counts.inReview += row.value
    else if (row.status === 'done') counts.done += row.value
    else if (row.status === 'cancelled') counts.cancelled += row.value
  }
  return counts
}

/** 批量查询事项列表页所需的验收轮次、截图数与代码引用数，避免 N+1 查询。 */
export async function findWorkItemEvidenceStats(db: Database, workItemIds: string[]) {
  const result = new Map<
    string,
    {
      verificationCount: number
      latestVerdict: VerificationVerdict | null
      screenshotCount: number
      codeReferenceCount: number
    }
  >()
  if (workItemIds.length === 0) return result
  for (const id of workItemIds) {
    result.set(id, { verificationCount: 0, latestVerdict: null, screenshotCount: 0, codeReferenceCount: 0 })
  }
  const [verifications, screenshots, codeRefs] = await Promise.all([
    db
      .select({
        workItemId: workItemVerification.work_item_id,
        round: workItemVerification.round,
        verdict: workItemVerification.verdict,
      })
      .from(workItemVerification)
      .where(inArray(workItemVerification.work_item_id, workItemIds))
      .orderBy(desc(workItemVerification.round)),
    db
      .select({ targetId: attachment.target_id, value: count() })
      .from(attachment)
      .where(
        and(
          eq(attachment.target_type, 'work_item'),
          inArray(attachment.target_id, workItemIds),
          eq(attachment.status, 'bound'),
          or(eq(attachment.stage, 'verification'), inArray(attachment.kind, ['screenshot', 'video'])),
        ),
      )
      .groupBy(attachment.target_id),
    db
      .select({ targetId: codeReference.target_id, value: count() })
      .from(codeReference)
      .where(and(eq(codeReference.target_type, 'work_item'), inArray(codeReference.target_id, workItemIds)))
      .groupBy(codeReference.target_id),
  ])
  for (const row of verifications) {
    const entry = result.get(row.workItemId)
    if (!entry) continue
    entry.verificationCount += 1
    if (entry.latestVerdict === null) entry.latestVerdict = toVerificationVerdict(row.verdict)
  }
  for (const row of screenshots) {
    if (!row.targetId) continue
    const entry = result.get(row.targetId)
    if (entry) entry.screenshotCount = row.value
  }
  for (const row of codeRefs) {
    const entry = result.get(row.targetId)
    if (entry) entry.codeReferenceCount = row.value
  }
  return result
}

/** 插入新事项。 */
export async function insertWorkItem(
  tx: TransactionDatabase,
  input: {
    id: string
    teamId: string
    projectId: string
    number: number
    type: WorkItemType
    title: string
    descriptionMarkdown: string | null
    status: WorkItemStatus
    assigneeUserId: string | null
    checklist: WorkItemChecklistItem[]
    createdByUserId: string
  },
): Promise<WorkItemRow> {
  const [row] = await tx
    .insert(workItem)
    .values({
      id: input.id,
      team_id: input.teamId,
      project_id: input.projectId,
      number: input.number,
      type: input.type,
      title: input.title,
      description_markdown: input.descriptionMarkdown,
      status: input.status,
      assignee_user_id: input.assigneeUserId,
      checklist: input.checklist,
      created_by_user_id: input.createdByUserId,
    })
    .returning()
  if (!row) throw new Error('事项写入失败')
  return row
}

/** 乐观锁更新事项主表字段与状态。 */
export async function updateWorkItemRow(
  tx: TransactionDatabase,
  workItemId: string,
  expectedVersion: number,
  values: {
    type?: WorkItemType
    title?: string
    descriptionMarkdown?: string | null
    status?: WorkItemStatus
    assigneeUserId?: string | null
    checklist?: WorkItemChecklistItem[]
  },
): Promise<WorkItemRow | undefined> {
  const [row] = await tx
    .update(workItem)
    .set({
      ...(values.type === undefined ? {} : { type: values.type }),
      ...(values.title === undefined ? {} : { title: values.title }),
      ...(values.descriptionMarkdown === undefined ? {} : { description_markdown: values.descriptionMarkdown }),
      ...(values.status === undefined ? {} : { status: values.status }),
      ...(values.assigneeUserId === undefined ? {} : { assignee_user_id: values.assigneeUserId }),
      ...(values.checklist === undefined ? {} : { checklist: values.checklist }),
      version: sql`${workItem.version} + 1`,
      updated_at: new Date(),
    })
    .where(and(eq(workItem.id, workItemId), eq(workItem.version, expectedVersion)))
    .returning()
  return row
}

/** 查询事项的所有验收记录，按轮次倒序排列。 */
export async function listWorkItemVerifications(
  executor: WorkItemExecutor,
  workItemId: string,
): Promise<WorkItemVerificationRow[]> {
  return executor
    .select()
    .from(workItemVerification)
    .where(eq(workItemVerification.work_item_id, workItemId))
    .orderBy(desc(workItemVerification.round))
}

/** 分配下一轮验收序号。 */
export async function nextVerificationRound(tx: TransactionDatabase, workItemId: string): Promise<number> {
  const [row] = await tx
    .select({ maxRound: max(workItemVerification.round) })
    .from(workItemVerification)
    .where(eq(workItemVerification.work_item_id, workItemId))
  return (row?.maxRound ?? 0) + 1
}

/** 插入一轮验收记录。 */
export async function insertWorkItemVerification(
  tx: TransactionDatabase,
  input: {
    id: string
    teamId: string
    projectId: string
    workItemId: string
    round: number
    summary: string
    commits: VerificationCommit[]
    diffStat: string | null
    checks: VerificationCheck[]
    attachmentIds: string[]
    submittedByUserId: string
  },
): Promise<WorkItemVerificationRow> {
  const [row] = await tx
    .insert(workItemVerification)
    .values({
      id: input.id,
      team_id: input.teamId,
      project_id: input.projectId,
      work_item_id: input.workItemId,
      round: input.round,
      summary: input.summary,
      commits: input.commits,
      diff_stat: input.diffStat,
      checks: input.checks,
      attachment_ids: input.attachmentIds,
      verdict: 'pending',
      submitted_by_user_id: input.submittedByUserId,
    })
    .returning()
  if (!row) throw new Error('验收记录写入失败')
  return row
}

/** 更新最新待验记录的审核结果。 */
export async function reviewLatestPendingVerification(
  tx: TransactionDatabase,
  workItemId: string,
  input: { verdict: 'approved' | 'rejected'; reviewNote: string | null; reviewedByUserId: string },
): Promise<WorkItemVerificationRow | undefined> {
  const [latest] = await tx
    .select()
    .from(workItemVerification)
    .where(and(eq(workItemVerification.work_item_id, workItemId), eq(workItemVerification.verdict, 'pending')))
    .orderBy(desc(workItemVerification.round))
    .limit(1)
  if (!latest) return undefined
  const now = new Date()
  const [updated] = await tx
    .update(workItemVerification)
    .set({
      verdict: input.verdict,
      review_note: input.reviewNote,
      reviewed_by_user_id: input.reviewedByUserId,
      reviewed_at: now,
      updated_at: now,
    })
    .where(eq(workItemVerification.id, latest.id))
    .returning()
  return updated
}

/** 读取事项已关联的同项目其他事项摘要。 */
export async function findLinkedWorkItems(
  executor: WorkItemExecutor,
  workItemId: string,
): Promise<LinkedWorkItemView[]> {
  const links = await executor
    .select({ sourceId: workItemLink.source_item_id, targetId: workItemLink.target_item_id })
    .from(workItemLink)
    .where(or(eq(workItemLink.source_item_id, workItemId), eq(workItemLink.target_item_id, workItemId)))
  const otherIds = [...new Set(links.map((item) => (item.sourceId === workItemId ? item.targetId : item.sourceId)))]
  if (otherIds.length === 0) return []
  const summaries = await findWorkItemSummaries(executor, otherIds)
  return summaries
    .sort((a, b) => a.number - b.number)
    .map((item) => ({ id: item.id, number: item.number, type: item.type, title: item.title, status: item.status }))
}

/** 插入对称事项关联。 */
export async function insertWorkItemLink(
  tx: TransactionDatabase,
  input: {
    id: string
    teamId: string
    projectId: string
    sourceItemId: string
    targetItemId: string
    createdByUserId: string
  },
) {
  const [row] = await tx
    .insert(workItemLink)
    .values({
      id: input.id,
      team_id: input.teamId,
      project_id: input.projectId,
      source_item_id: input.sourceItemId,
      target_item_id: input.targetItemId,
      created_by_user_id: input.createdByUserId,
    })
    .returning()
  if (!row) throw new Error('事项关联写入失败')
  return row
}

/** 删除对称事项关联。 */
export async function deleteWorkItemLink(
  tx: TransactionDatabase,
  sourceItemId: string,
  targetItemId: string,
): Promise<boolean> {
  const rows = await tx
    .delete(workItemLink)
    .where(and(eq(workItemLink.source_item_id, sourceItemId), eq(workItemLink.target_item_id, targetItemId)))
    .returning({ id: workItemLink.id })
  return rows.length > 0
}

/** 按项目批量统计未完成的需求与 Bug 数量，供项目列表与统计接口展示。 */
export async function countOpenWorkItemsByProjects(
  db: Database,
  projectIds: string[],
): Promise<Map<string, { openRequirements: number; openBugs: number }>> {
  const map = new Map<string, { openRequirements: number; openBugs: number }>()
  for (const id of projectIds) map.set(id, { openRequirements: 0, openBugs: 0 })
  if (projectIds.length === 0) return map
  const rows = await db
    .select({ projectId: workItem.project_id, type: workItem.type, value: count() })
    .from(workItem)
    .where(
      and(inArray(workItem.project_id, projectIds), inArray(workItem.status, ['todo', 'in_progress', 'in_review'])),
    )
    .groupBy(workItem.project_id, workItem.type)
  for (const row of rows) {
    const entry = map.get(row.projectId)
    if (!entry) continue
    if (row.type === 'bug') entry.openBugs += row.value
    else entry.openRequirements += row.value
  }
  return map
}
