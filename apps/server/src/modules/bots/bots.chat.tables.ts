import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { appSchema } from '../../platform/database/namespace.ts'
import { teamAuditColumns } from '../../platform/database/team-audit-columns.ts'

/** 会话记录行更新序号序列，保证 SSE 断线补拉全局严格递增。 */
export const botChatRowUpdatedSeq = appSchema.sequence('bot_chat_row_updated_seq', {
  startWith: 1,
  increment: 1,
})

/** 云端 GrokBot 会话：私聊（每成员×Bot 唯一长期时间线）与群聊（可归档/软删除）。 */
export const botChat = appSchema.table(
  'bot_chat',
  {
    ...teamAuditColumns(),
    kind: text('kind').notNull(),
    name: varchar('name', { length: 100 }).notNull().default(''),
    bot_id: uuid('bot_id'),
    owner_user_id: uuid('owner_user_id'),
    instructions: text('instructions').notNull().default(''),
    generation: integer('generation').notNull().default(1),
    compaction_summary: text('compaction_summary'),
    compacted_up_to_seq: bigint('compacted_up_to_seq', { mode: 'number' }).notNull().default(0),
    last_row_at: timestamp('last_row_at', { withTimezone: true, mode: 'date' }),
    archived_at: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
    deleted_at: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
    created_by: uuid('created_by').notNull(),
  },
  (table) => [
    primaryKey({ name: 'pk_bot_chat_id', columns: [table.id] }),
    uniqueIndex('uk_bot_chat_dm_active')
      .on(table.team_id, table.owner_user_id, table.bot_id)
      .where(sql`${table.kind} = 'dm' and ${table.deleted_at} is null`),
    index('idx_bot_chat_team_recent')
      .on(table.team_id, table.last_row_at, table.created_at)
      .where(sql`${table.deleted_at} is null`),
    check('ck_bot_chat_kind', sql`${table.kind} in ('dm', 'group')`),
    check(
      'ck_bot_chat_dm_fields',
      sql`(${table.kind} = 'dm' and ${table.owner_user_id} is not null and ${table.bot_id} is not null)
        or (${table.kind} = 'group' and ${table.owner_user_id} is null)`,
    ),
    check('ck_bot_chat_generation', sql`${table.generation} >= 1 and ${table.compacted_up_to_seq} >= 0`),
  ],
)

/** 会话成员表（支持人类成员和 Bot 成员，软移除保留历史可见性）。 */
export const botChatMember = appSchema.table(
  'bot_chat_member',
  {
    ...teamAuditColumns(),
    chat_id: uuid('chat_id').notNull(),
    member_kind: text('member_kind').notNull(),
    member_id: uuid('member_id').notNull(),
    added_by: uuid('added_by').notNull(),
    removed_at: timestamp('removed_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    primaryKey({ name: 'pk_bot_chat_member_id', columns: [table.id] }),
    uniqueIndex('uk_bot_chat_member_active')
      .on(table.chat_id, table.member_kind, table.member_id)
      .where(sql`${table.removed_at} is null`),
    index('idx_bot_chat_member_lookup')
      .on(table.team_id, table.member_kind, table.member_id)
      .where(sql`${table.removed_at} is null`),
    check('ck_bot_chat_member_kind', sql`${table.member_kind} in ('user', 'bot')`),
  ],
)

/** 单一事实源的会话记录行表，UI 展示与 LLM 上下文回放共用同一份数据。 */
export const botChatRow = appSchema.table(
  'bot_chat_row',
  {
    ...teamAuditColumns(),
    chat_id: uuid('chat_id').notNull(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    updated_seq: bigint('updated_seq', { mode: 'number' })
      .notNull()
      .default(sql`nextval('app.bot_chat_row_updated_seq')`),
    generation: integer('generation').notNull().default(1),
    kind: text('kind').notNull(),
    speaker_kind: text('speaker_kind').notNull(),
    speaker_id: uuid('speaker_id'),
    run_id: uuid('run_id'),
    client_request_id: varchar('client_request_id', { length: 120 }),
    body: jsonb('body').notNull(),
  },
  (table) => [
    primaryKey({ name: 'pk_bot_chat_row_id', columns: [table.id] }),
    uniqueIndex('uk_bot_chat_row_seq').on(table.seq),
    uniqueIndex('uk_bot_chat_row_client_req')
      .on(table.chat_id, table.client_request_id)
      .where(sql`${table.client_request_id} is not null`),
    index('idx_bot_chat_row_chat_seq').on(table.chat_id, table.seq),
    index('idx_bot_chat_row_chat_gen_seq').on(table.chat_id, table.generation, table.seq),
    index('idx_bot_chat_row_chat_updated').on(table.chat_id, table.updated_seq),
    index('idx_bot_chat_row_run').on(table.run_id, table.seq),
    check(
      'ck_bot_chat_row_kind',
      sql`${table.kind} in (
        'user_message',
        'assistant_message',
        'tool_call',
        'approval_card',
        'subagent_status',
        'routine_banner',
        'divider',
        'system_notice'
      )`,
    ),
    check('ck_bot_chat_row_speaker', sql`${table.speaker_kind} in ('user', 'bot', 'system')`),
    check('ck_bot_chat_row_generation', sql`${table.generation} >= 1`),
  ],
)

/** 非阻塞写操作审批记录，审批期间释放会话锁且支持单次批准、始终允许或拒绝。 */
export const botApproval = appSchema.table(
  'bot_approval',
  {
    ...teamAuditColumns(),
    chat_id: uuid('chat_id').notNull(),
    run_id: uuid('run_id').notNull(),
    row_id: uuid('row_id').notNull(),
    bot_id: uuid('bot_id').notNull(),
    trigger_user_id: uuid('trigger_user_id').notNull(),
    tool_name: varchar('tool_name', { length: 100 }).notNull(),
    tool_domain: varchar('tool_domain', { length: 40 }).notNull(),
    summary: varchar('summary', { length: 400 }).notNull(),
    args: jsonb('args').notNull(),
    status: text('status').notNull().default('pending'),
    decided_by: uuid('decided_by'),
    decided_at: timestamp('decided_at', { withTimezone: true, mode: 'date' }),
    decision_note: varchar('decision_note', { length: 300 }),
    expires_at: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'pk_bot_approval_id', columns: [table.id] }),
    index('idx_bot_approval_chat_status').on(table.chat_id, table.status, table.created_at),
    index('idx_bot_approval_team_pending')
      .on(table.team_id, table.expires_at)
      .where(sql`${table.status} = 'pending'`),
    index('idx_bot_approval_run').on(table.run_id),
    check(
      'ck_bot_approval_status',
      sql`${table.status} in ('pending', 'approved', 'always_allowed', 'rejected', 'expired', 'cancelled')`,
    ),
  ],
)

/** Bot 工具级自动审批策略（如某写工具已点击「始终允许」或禁止）。 */
export const botToolPolicy = appSchema.table(
  'bot_tool_policy',
  {
    ...teamAuditColumns(),
    bot_id: uuid('bot_id').notNull(),
    tool_name: varchar('tool_name', { length: 100 }).notNull(),
    effect: text('effect').notNull().default('allow'),
    created_by: uuid('created_by').notNull(),
  },
  (table) => [
    primaryKey({ name: 'pk_bot_tool_policy_id', columns: [table.id] }),
    unique('uk_bot_tool_policy_bot_tool').on(table.team_id, table.bot_id, table.tool_name),
    check('ck_bot_tool_policy_effect', sql`${table.effect} in ('allow', 'deny')`),
  ],
)

/** Bot 自动化任务（Routine）：支持 Cron 定时触发与 DevOps 平台事件触发。 */
export const botRoutine = appSchema.table(
  'bot_routine',
  {
    ...teamAuditColumns(),
    bot_id: uuid('bot_id').notNull(),
    chat_id: uuid('chat_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    prompt: text('prompt').notNull(),
    trigger_kind: text('trigger_kind').notNull(),
    cron_expression: varchar('cron_expression', { length: 80 }),
    timezone: varchar('timezone', { length: 64 }).notNull().default('Asia/Shanghai'),
    event_type: varchar('event_type', { length: 60 }),
    event_project_id: uuid('event_project_id'),
    execution_mode: text('execution_mode').notNull().default('in_chat'),
    enabled: boolean('enabled').notNull().default(true),
    next_run_at: timestamp('next_run_at', { withTimezone: true, mode: 'date' }),
    last_run_at: timestamp('last_run_at', { withTimezone: true, mode: 'date' }),
    last_status: text('last_status'),
    created_by: uuid('created_by').notNull(),
  },
  (table) => [
    primaryKey({ name: 'pk_bot_routine_id', columns: [table.id] }),
    index('idx_bot_routine_due')
      .on(table.next_run_at)
      .where(sql`${table.enabled} = true and ${table.trigger_kind} = 'cron' and ${table.next_run_at} is not null`),
    index('idx_bot_routine_event')
      .on(table.team_id, table.event_type, table.event_project_id)
      .where(sql`${table.enabled} = true and ${table.trigger_kind} = 'event'`),
    index('idx_bot_routine_bot').on(table.team_id, table.bot_id, table.created_at),
    index('idx_bot_routine_chat').on(table.chat_id, table.created_at),
    check(
      'ck_bot_routine_trigger',
      sql`(${table.trigger_kind} = 'cron' and ${table.cron_expression} is not null and ${table.event_type} is null)
        or (${table.trigger_kind} = 'event' and ${table.event_type} in ('pipeline.run.failed', 'pipeline.run.succeeded', 'bug.created', 'requirement.submitted_for_test') and ${table.cron_expression} is null)`,
    ),
    check('ck_bot_routine_mode', sql`${table.execution_mode} in ('in_chat', 'alongside')`),
    check(
      'ck_bot_routine_last_status',
      sql`${table.last_status} is null or ${table.last_status} in ('succeeded', 'failed', 'stopped', 'skipped')`,
    ),
  ],
)
