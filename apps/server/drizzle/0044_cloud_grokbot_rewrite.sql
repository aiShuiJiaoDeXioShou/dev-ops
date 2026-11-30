CREATE SEQUENCE "app"."bot_chat_row_updated_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "app"."bot_approval" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"chat_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"trigger_user_id" uuid NOT NULL,
	"tool_name" varchar(100) NOT NULL,
	"tool_domain" varchar(40) NOT NULL,
	"summary" varchar(400) NOT NULL,
	"args" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" varchar(300),
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pk_bot_approval_id" PRIMARY KEY("id"),
	CONSTRAINT "ck_bot_approval_status" CHECK ("app"."bot_approval"."status" in ('pending', 'approved', 'always_allowed', 'rejected', 'expired', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "app"."bot_chat" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"name" varchar(100) DEFAULT '' NOT NULL,
	"bot_id" uuid,
	"owner_user_id" uuid,
	"instructions" text DEFAULT '' NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"compaction_summary" text,
	"compacted_up_to_seq" bigint DEFAULT 0 NOT NULL,
	"last_row_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	CONSTRAINT "pk_bot_chat_id" PRIMARY KEY("id"),
	CONSTRAINT "ck_bot_chat_kind" CHECK ("app"."bot_chat"."kind" in ('dm', 'group')),
	CONSTRAINT "ck_bot_chat_dm_fields" CHECK (("app"."bot_chat"."kind" = 'dm' and "app"."bot_chat"."owner_user_id" is not null and "app"."bot_chat"."bot_id" is not null)
        or ("app"."bot_chat"."kind" = 'group' and "app"."bot_chat"."owner_user_id" is null)),
	CONSTRAINT "ck_bot_chat_generation" CHECK ("app"."bot_chat"."generation" >= 1 and "app"."bot_chat"."compacted_up_to_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "app"."bot_chat_member" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"chat_id" uuid NOT NULL,
	"member_kind" text NOT NULL,
	"member_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "pk_bot_chat_member_id" PRIMARY KEY("id"),
	CONSTRAINT "ck_bot_chat_member_kind" CHECK ("app"."bot_chat_member"."member_kind" in ('user', 'bot'))
);
--> statement-breakpoint
CREATE TABLE "app"."bot_chat_row" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"chat_id" uuid NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "app"."bot_chat_row_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"updated_seq" bigint DEFAULT nextval('app.bot_chat_row_updated_seq') NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"speaker_kind" text NOT NULL,
	"speaker_id" uuid,
	"run_id" uuid,
	"client_request_id" varchar(120),
	"body" jsonb NOT NULL,
	CONSTRAINT "pk_bot_chat_row_id" PRIMARY KEY("id"),
	CONSTRAINT "ck_bot_chat_row_kind" CHECK ("app"."bot_chat_row"."kind" in (
        'user_message',
        'assistant_message',
        'tool_call',
        'approval_card',
        'subagent_status',
        'routine_banner',
        'divider',
        'system_notice'
      )),
	CONSTRAINT "ck_bot_chat_row_speaker" CHECK ("app"."bot_chat_row"."speaker_kind" in ('user', 'bot', 'system')),
	CONSTRAINT "ck_bot_chat_row_generation" CHECK ("app"."bot_chat_row"."generation" >= 1)
);
--> statement-breakpoint
CREATE TABLE "app"."bot_routine" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"bot_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"prompt" text NOT NULL,
	"trigger_kind" text NOT NULL,
	"cron_expression" varchar(80),
	"timezone" varchar(64) DEFAULT 'Asia/Shanghai' NOT NULL,
	"event_type" varchar(60),
	"event_project_id" uuid,
	"execution_mode" text DEFAULT 'in_chat' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_status" text,
	"created_by" uuid NOT NULL,
	CONSTRAINT "pk_bot_routine_id" PRIMARY KEY("id"),
	CONSTRAINT "ck_bot_routine_trigger" CHECK (("app"."bot_routine"."trigger_kind" = 'cron' and "app"."bot_routine"."cron_expression" is not null and "app"."bot_routine"."event_type" is null)
        or ("app"."bot_routine"."trigger_kind" = 'event' and "app"."bot_routine"."event_type" in ('pipeline.run.failed', 'pipeline.run.succeeded', 'bug.created', 'requirement.submitted_for_test') and "app"."bot_routine"."cron_expression" is null)),
	CONSTRAINT "ck_bot_routine_mode" CHECK ("app"."bot_routine"."execution_mode" in ('in_chat', 'alongside')),
	CONSTRAINT "ck_bot_routine_last_status" CHECK ("app"."bot_routine"."last_status" is null or "app"."bot_routine"."last_status" in ('succeeded', 'failed', 'stopped', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "app"."bot_tool_policy" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"bot_id" uuid NOT NULL,
	"tool_name" varchar(100) NOT NULL,
	"effect" text DEFAULT 'allow' NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "pk_bot_tool_policy_id" PRIMARY KEY("id"),
	CONSTRAINT "uk_bot_tool_policy_bot_tool" UNIQUE("team_id","bot_id","tool_name"),
	CONSTRAINT "ck_bot_tool_policy_effect" CHECK ("app"."bot_tool_policy"."effect" in ('allow', 'deny'))
);
--> statement-breakpoint
ALTER TABLE "app"."bot_api_call" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_conversation" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_conversation_bot_setting" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_conversation_member" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_event" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_memory_cursor" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_message" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_message_feedback" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_room_relay" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_run_input" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_session" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_session_entry" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_task" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_task_handoff" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_task_input" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_task_result" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_task_review" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."work_tag" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."work_tag_link" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bot_run_token" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "app"."bot_api_call" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_conversation" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_conversation_bot_setting" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_conversation_member" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_event" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_memory_cursor" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_message" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_message_feedback" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_room_relay" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_run_input" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_session" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_session_entry" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_task" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_task_handoff" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_task_input" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_task_result" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_task_review" CASCADE;--> statement-breakpoint
DROP TABLE "app"."work_tag" CASCADE;--> statement-breakpoint
DROP TABLE "app"."work_tag_link" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bot_run_token" CASCADE;--> statement-breakpoint
ALTER TABLE "app"."bot" DROP CONSTRAINT "uk_bot_team_name";--> statement-breakpoint
ALTER TABLE "app"."bot" DROP CONSTRAINT "ck_bot_access_mode";--> statement-breakpoint
ALTER TABLE "app"."bot_memory" DROP CONSTRAINT "ck_bot_memory_source";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP CONSTRAINT "ck_bot_run_kind";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP CONSTRAINT "ck_bot_run_conversation";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP CONSTRAINT "ck_bot_run_relay_role";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP CONSTRAINT "ck_bot_run_status";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP CONSTRAINT "ck_bot_run_failure";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP CONSTRAINT "ck_bot_run_counters";--> statement-breakpoint
DROP INDEX "app"."uk_bot_run_conversation_running";--> statement-breakpoint
DROP INDEX "app"."uk_bot_run_bot_consolidation_running";--> statement-breakpoint
DROP INDEX "app"."idx_bot_run_task";--> statement-breakpoint
DROP INDEX "app"."idx_bot_run_relay";--> statement-breakpoint
ALTER TABLE "app"."bot" ADD COLUMN "thinking_level" text DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."bot" ADD COLUMN "approval_mode" text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."bot" ADD COLUMN "enabled_domains" jsonb DEFAULT '["projects","requirements","bugs","code","pipeline","delivery","knowledge"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."bot" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."bot_memory" ADD COLUMN "source_chat_id" uuid;--> statement-breakpoint
TRUNCATE TABLE "app"."bot_run";--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "chat_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "trigger_row_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "parent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "subagent_label" varchar(80);--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "subagent_goal" text;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "run_mode" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "pending_state" jsonb;--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD COLUMN "result_summary" text;--> statement-breakpoint
CREATE INDEX "idx_bot_approval_chat_status" ON "app"."bot_approval" USING btree ("chat_id","status","created_at");--> statement-breakpoint
CREATE INDEX "idx_bot_approval_team_pending" ON "app"."bot_approval" USING btree ("team_id","expires_at") WHERE "app"."bot_approval"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_bot_approval_run" ON "app"."bot_approval" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uk_bot_chat_dm_active" ON "app"."bot_chat" USING btree ("team_id","owner_user_id","bot_id") WHERE "app"."bot_chat"."kind" = 'dm' and "app"."bot_chat"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_bot_chat_team_recent" ON "app"."bot_chat" USING btree ("team_id","last_row_at","created_at") WHERE "app"."bot_chat"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "uk_bot_chat_member_active" ON "app"."bot_chat_member" USING btree ("chat_id","member_kind","member_id") WHERE "app"."bot_chat_member"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "idx_bot_chat_member_lookup" ON "app"."bot_chat_member" USING btree ("team_id","member_kind","member_id") WHERE "app"."bot_chat_member"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "uk_bot_chat_row_seq" ON "app"."bot_chat_row" USING btree ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX "uk_bot_chat_row_client_req" ON "app"."bot_chat_row" USING btree ("chat_id","client_request_id") WHERE "app"."bot_chat_row"."client_request_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_bot_chat_row_chat_seq" ON "app"."bot_chat_row" USING btree ("chat_id","seq");--> statement-breakpoint
CREATE INDEX "idx_bot_chat_row_chat_gen_seq" ON "app"."bot_chat_row" USING btree ("chat_id","generation","seq");--> statement-breakpoint
CREATE INDEX "idx_bot_chat_row_chat_updated" ON "app"."bot_chat_row" USING btree ("chat_id","updated_seq");--> statement-breakpoint
CREATE INDEX "idx_bot_chat_row_run" ON "app"."bot_chat_row" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "idx_bot_routine_due" ON "app"."bot_routine" USING btree ("next_run_at") WHERE "app"."bot_routine"."enabled" = true and "app"."bot_routine"."trigger_kind" = 'cron' and "app"."bot_routine"."next_run_at" is not null;--> statement-breakpoint
CREATE INDEX "idx_bot_routine_event" ON "app"."bot_routine" USING btree ("team_id","event_type","event_project_id") WHERE "app"."bot_routine"."enabled" = true and "app"."bot_routine"."trigger_kind" = 'event';--> statement-breakpoint
CREATE INDEX "idx_bot_routine_bot" ON "app"."bot_routine" USING btree ("team_id","bot_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_bot_routine_chat" ON "app"."bot_routine" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uk_bot_team_name_active" ON "app"."bot" USING btree ("team_id","name") WHERE "app"."bot"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_bot_team_active" ON "app"."bot" USING btree ("team_id","created_at") WHERE "app"."bot"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "uk_bot_run_chat_bot_running" ON "app"."bot_run" USING btree ("chat_id","bot_id") WHERE "app"."bot_run"."status" = 'running' and "app"."bot_run"."run_mode" in ('chat', 'routine_in_chat');--> statement-breakpoint
CREATE INDEX "idx_bot_run_chat" ON "app"."bot_run" USING btree ("chat_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_bot_run_parent" ON "app"."bot_run" USING btree ("parent_run_id","status");--> statement-breakpoint
ALTER TABLE "app"."bot" DROP COLUMN "access_mode";--> statement-breakpoint
ALTER TABLE "app"."bot_memory" DROP COLUMN "source_conversation_id";--> statement-breakpoint
ALTER TABLE "app"."bot_memory" DROP COLUMN "source_kind";--> statement-breakpoint
ALTER TABLE "app"."bot_memory" DROP COLUMN "source_detail";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "conversation_id";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "task_id";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "trigger_message_id";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "input_version";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "relay_id";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "relay_role";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "hop";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "is_skipped";--> statement-breakpoint
ALTER TABLE "app"."bot_run" DROP COLUMN "relay_mentions";--> statement-breakpoint
ALTER TABLE "app"."bot" ADD CONSTRAINT "ck_bot_thinking_level" CHECK ("app"."bot"."thinking_level" in ('off', 'minimal', 'low', 'medium', 'high', 'xhigh'));--> statement-breakpoint
ALTER TABLE "app"."bot" ADD CONSTRAINT "ck_bot_approval_mode" CHECK ("app"."bot"."approval_mode" in ('ask', 'never'));--> statement-breakpoint
ALTER TABLE "app"."bot" ADD CONSTRAINT "ck_bot_enabled_domains" CHECK (jsonb_typeof("app"."bot"."enabled_domains") = 'array');--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD CONSTRAINT "ck_bot_run_mode" CHECK ("app"."bot_run"."run_mode" in ('chat', 'subagent', 'routine_in_chat', 'routine_alongside'));--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD CONSTRAINT "ck_bot_run_subagent" CHECK (("app"."bot_run"."run_mode" = 'subagent') = ("app"."bot_run"."parent_run_id" is not null));--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD CONSTRAINT "ck_bot_run_status" CHECK ("app"."bot_run"."status" in ('queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'stopped'));--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD CONSTRAINT "ck_bot_run_failure" CHECK (
    ("app"."bot_run"."status" = 'failed') = ("app"."bot_run"."failure_kind" is not null)
    and ("app"."bot_run"."failure_kind" is null or "app"."bot_run"."failure_kind" in
      ('model_error', 'model_quota', 'timeout', 'turn_limit', 'execution_interrupted', 'model_unavailable', 'tool_error',
       'budget_exhausted', 'context_overflow'))
  );--> statement-breakpoint
ALTER TABLE "app"."bot_run" ADD CONSTRAINT "ck_bot_run_counters" CHECK ("app"."bot_run"."lease_epoch" >= 0 and "app"."bot_run"."turns" >= 0);--> statement-breakpoint
COMMENT ON COLUMN "app"."bot"."thinking_level" IS '默认推理深度：off/minimal/low/medium/high/xhigh';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot"."approval_mode" IS '写操作审批策略：ask 需确认，never 自动执行';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot"."enabled_domains" IS 'Bot 已授权调用的 DevOps 平台业务域白名单（JSON 数组）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot"."deleted_at" IS '软删除时间，非空表示 Bot 已移除且名称释放';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_memory"."source_chat_id" IS '产出该记忆的来源会话 ID（可选）';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_run" IS '单次云端 GrokBot 运行，支持对话、审批暂停恢复、隐藏子代理与定时任务';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."chat_id" IS '所属会话 ID（DM 或群聊）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."trigger_row_id" IS '触发本次运行的用户消息行 ID（定时任务或子代理可为空）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."parent_run_id" IS '父运行 ID，仅 subagent 模式非空';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."subagent_label" IS '隐藏子代理短标题';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."subagent_goal" IS '隐藏子代理目标描述';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."routine_id" IS '触发本次运行的自动化任务（Routine）ID';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."run_mode" IS '运行模式：chat 对话，subagent 隐藏子代理，routine_in_chat 会话内定时，routine_alongside 旁路定时';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."status" IS '运行状态：queued/running/waiting_approval/succeeded/failed/stopped';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."pending_state" IS '等待审批期间保存的模型续跑状态快照（JSONB）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_run"."result_summary" IS '子代理或旁路定时任务的最终结果摘要';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_chat" IS '云端 GrokBot 会话：私聊（每成员×Bot 唯一长期时间线）与群聊';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."kind" IS '会话类型：dm 私聊，group 群聊';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."name" IS '群聊名称，私聊默认空字符串';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."bot_id" IS '私聊绑定的 Bot ID 或群聊默认负责人 Bot ID';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."owner_user_id" IS '私聊所属成员 ID，群聊为空';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."instructions" IS '群聊协作规则或背景说明';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."generation" IS '上下文世代号，每次开启新上下文递增 1';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."compaction_summary" IS '当前世代自动压缩后的历史上下文摘要';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."compacted_up_to_seq" IS '已纳入压缩摘要的最大记录行序号';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."last_row_at" IS '最近一条记录行的时间，用于会话列表排序';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."archived_at" IS '群聊归档时间，非空表示已归档';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat"."deleted_at" IS '会话软删除时间，非空表示已删除';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_chat_member" IS '会话成员表，记录参与对话的人类成员与 Bot';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_member"."member_kind" IS '成员类型：user 人类成员，bot 智能体';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_member"."member_id" IS '成员 ID（用户 ID 或 Bot ID）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_member"."removed_at" IS '移出时间，空值表示有效成员';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_chat_row" IS '单一事实源会话记录行，UI 展示与模型上下文回放共用';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_row"."seq" IS '全局递增展示序号';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_row"."updated_seq" IS '每次写入或流式状态更新递增，用于 SSE 断线补拉';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_row"."generation" IS '所属上下文世代号，仅最新世代送入模型';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_row"."kind" IS '行类型：user_message/assistant_message/tool_call/approval_card/subagent_status/routine_banner/divider/system_notice';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_row"."speaker_kind" IS '发言方类型：user/bot/system';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_chat_row"."body" IS '按 kind 区分的结构化行内容（JSONB）';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_approval" IS '非阻塞工具审批记录，等待期间不锁定会话对话';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_approval"."tool_name" IS '待审批的平台或 MCP 工具名称';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_approval"."tool_domain" IS '工具所属业务域';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_approval"."summary" IS '面向审批人的中文操作摘要';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_approval"."status" IS '审批状态：pending/approved/always_allowed/rejected/expired/cancelled';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_approval"."expires_at" IS '审批超时时间';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_tool_policy" IS 'Bot 级工具自动放行或禁止策略';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_tool_policy"."effect" IS '策略动作：allow 始终允许，deny 始终拒绝';--> statement-breakpoint
COMMENT ON TABLE "app"."bot_routine" IS 'Bot 自动化任务（Cron 定时或 DevOps 平台事件触发）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_routine"."trigger_kind" IS '触发类型：cron 定时，event 平台事件';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_routine"."cron_expression" IS '5 段标准 Cron 表达式（仅 cron 模式）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_routine"."timezone" IS 'Cron 调度使用的 IANA 时区，默认 Asia/Shanghai';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_routine"."event_type" IS '监听的 DevOps 平台事件类型（仅 event 模式）';--> statement-breakpoint
COMMENT ON COLUMN "app"."bot_routine"."execution_mode" IS '执行模式：in_chat 写回会话上下文，alongside 旁路静默执行后回报摘要';
