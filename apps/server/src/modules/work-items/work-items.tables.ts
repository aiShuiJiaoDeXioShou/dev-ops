import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { appSchema } from '../../platform/database/namespace.ts'
import type { VerificationCheck, VerificationCommit, WorkItemChecklistItem } from './work-items.rules.ts'

/** 统一事项记录项：合并需求（feature）、缺陷（bug）与杂项（chore），项目内共享递增编号。 */
export const workItem = appSchema.table(
  'work_item',
  {
    id: uuid('id').notNull(),
    team_id: uuid('team_id').notNull(),
    project_id: uuid('project_id').notNull(),
    number: integer('number').notNull(),
    type: text('type').notNull().default('feature'),
    title: text('title').notNull(),
    description_markdown: text('description_markdown'),
    status: text('status').notNull().default('todo'),
    assignee_user_id: uuid('assignee_user_id'),
    checklist: jsonb('checklist').$type<WorkItemChecklistItem[]>().notNull().default([]),
    version: integer('version').notNull().default(1),
    created_by_user_id: uuid('created_by_user_id').notNull(),
    created_at: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'pk_work_item_id', columns: [table.id] }),
    unique('uk_work_item_project_number').on(table.project_id, table.number),
    check('ck_work_item_type', sql`${table.type} in ('feature', 'bug', 'chore')`),
    check('ck_work_item_status', sql`${table.status} in ('todo', 'in_progress', 'in_review', 'done', 'cancelled')`),
    index('idx_work_item_project_status').on(table.project_id, table.status, table.updated_at, table.id),
    index('idx_work_item_project_type').on(table.project_id, table.type, table.status, table.updated_at, table.id),
    index('idx_work_item_project_updated').on(table.project_id, table.updated_at, table.id),
    index('idx_work_item_project_assignee').on(table.project_id, table.assignee_user_id),
    index('idx_work_item_team').on(table.team_id),
  ],
)

/** 事项验证与交付记录：按轮次沉淀真实 Git 提交、检查项与测试截图，供人类一键验收或打回。 */
export const workItemVerification = appSchema.table(
  'work_item_verification',
  {
    id: uuid('id').notNull(),
    team_id: uuid('team_id').notNull(),
    project_id: uuid('project_id').notNull(),
    work_item_id: uuid('work_item_id').notNull(),
    round: integer('round').notNull(),
    summary: text('summary').notNull(),
    commits: jsonb('commits').$type<VerificationCommit[]>().notNull().default([]),
    diff_stat: text('diff_stat'),
    checks: jsonb('checks').$type<VerificationCheck[]>().notNull().default([]),
    attachment_ids: jsonb('attachment_ids').$type<string[]>().notNull().default([]),
    verdict: text('verdict').notNull().default('pending'),
    review_note: text('review_note'),
    submitted_by_user_id: uuid('submitted_by_user_id').notNull(),
    reviewed_by_user_id: uuid('reviewed_by_user_id'),
    reviewed_at: timestamp('reviewed_at', { withTimezone: true, mode: 'date' }),
    created_at: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'pk_work_item_verification_id', columns: [table.id] }),
    unique('uk_work_item_verification_round').on(table.work_item_id, table.round),
    check('ck_work_item_verification_verdict', sql`${table.verdict} in ('pending', 'approved', 'rejected')`),
    index('idx_work_item_verification_item').on(table.work_item_id, table.round),
    index('idx_work_item_verification_project').on(table.project_id, table.created_at),
  ],
)

/** 同项目事项间的对称关联；写入前按 UUID 字典序归一化，避免重复反向记录。 */
export const workItemLink = appSchema.table(
  'work_item_link',
  {
    id: uuid('id').notNull(),
    team_id: uuid('team_id').notNull(),
    project_id: uuid('project_id').notNull(),
    source_item_id: uuid('source_item_id').notNull(),
    target_item_id: uuid('target_item_id').notNull(),
    created_by_user_id: uuid('created_by_user_id').notNull(),
    created_at: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'pk_work_item_link_id', columns: [table.id] }),
    unique('uk_work_item_link_pair').on(table.source_item_id, table.target_item_id),
    check('ck_work_item_link_order', sql`${table.source_item_id} < ${table.target_item_id}`),
    index('idx_work_item_link_target').on(table.target_item_id),
  ],
)
