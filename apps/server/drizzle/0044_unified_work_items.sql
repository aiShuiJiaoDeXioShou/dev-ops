CREATE TABLE "app"."work_item" (
	"id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"type" text DEFAULT 'feature' NOT NULL,
	"title" text NOT NULL,
	"description_markdown" text,
	"status" text DEFAULT 'todo' NOT NULL,
	"assignee_user_id" uuid,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_work_item_id" PRIMARY KEY("id"),
	CONSTRAINT "uk_work_item_project_number" UNIQUE("project_id","number"),
	CONSTRAINT "ck_work_item_type" CHECK ("app"."work_item"."type" in ('feature', 'bug', 'chore')),
	CONSTRAINT "ck_work_item_status" CHECK ("app"."work_item"."status" in ('todo', 'in_progress', 'in_review', 'done', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "app"."work_item_link" (
	"id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source_item_id" uuid NOT NULL,
	"target_item_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_work_item_link_id" PRIMARY KEY("id"),
	CONSTRAINT "uk_work_item_link_pair" UNIQUE("source_item_id","target_item_id"),
	CONSTRAINT "ck_work_item_link_order" CHECK ("app"."work_item_link"."source_item_id" < "app"."work_item_link"."target_item_id")
);
--> statement-breakpoint
CREATE TABLE "app"."work_item_verification" (
	"id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"summary" text NOT NULL,
	"commits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"diff_stat" text,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attachment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"verdict" text DEFAULT 'pending' NOT NULL,
	"review_note" text,
	"submitted_by_user_id" uuid NOT NULL,
	"reviewed_by_user_id" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_work_item_verification_id" PRIMARY KEY("id"),
	CONSTRAINT "uk_work_item_verification_round" UNIQUE("work_item_id","round"),
	CONSTRAINT "ck_work_item_verification_verdict" CHECK ("app"."work_item_verification"."verdict" in ('pending', 'approved', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "app"."activity" DROP CONSTRAINT "ck_activity_entity_type";--> statement-breakpoint
ALTER TABLE "app"."attachment" DROP CONSTRAINT "ck_attachment_target";--> statement-breakpoint
ALTER TABLE "app"."build_record_target" DROP CONSTRAINT "ck_build_record_target_type";--> statement-breakpoint
ALTER TABLE "app"."code_reference" DROP CONSTRAINT "ck_code_reference_target_type";--> statement-breakpoint
ALTER TABLE "app"."comment" DROP CONSTRAINT "ck_comment_entity_type";--> statement-breakpoint
ALTER TABLE "app"."attachment" ADD COLUMN "stage" text DEFAULT 'context' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."attachment" ADD COLUMN "kind" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
WITH legacy_items AS (
	SELECT
		r.id,
		r.team_id,
		r.project_id,
		'feature'::text AS type,
		r.title,
		NULLIF(btrim(concat_ws(E'\n\n',
			CASE
				WHEN r.content_mode = 'markdown' THEN r.content_markdown
				ELSE concat_ws(E'\n\n', '[外部文档](' || r.external_url || ')', r.external_summary)
			END,
			CASE
				WHEN r.acceptance_criteria IS NOT NULL AND length(btrim(r.acceptance_criteria)) > 0
					THEN E'## 验收标准\n\n' || r.acceptance_criteria
				ELSE NULL
			END
		)), '') AS description_markdown,
		CASE r.status
			WHEN 'pending' THEN 'todo'
			WHEN 'in_development' THEN 'in_progress'
			WHEN 'submitted' THEN 'in_review'
			WHEN 'in_testing' THEN 'in_review'
			WHEN 'passed' THEN 'done'
			WHEN 'cancelled' THEN 'cancelled'
			ELSE 'todo'
		END AS status,
		COALESCE(r.dev_owner_user_id, r.test_owner_user_id) AS assignee_user_id,
		COALESCE(
			(
				SELECT jsonb_agg(
					jsonb_build_object(
						'id', t.task->>'id',
						'title', t.task->>'title',
						'done', COALESCE((t.task->>'done')::boolean, false)
					)
				)
				FROM jsonb_array_elements(COALESCE(r.work_plan, '[]'::jsonb)) AS n(node)
				CROSS JOIN LATERAL jsonb_array_elements(COALESCE(n.node->'tasks', '[]'::jsonb)) AS t(task)
			),
			'[]'::jsonb
		) AS checklist,
		r.version,
		r.created_by_user_id,
		r.created_at,
		r.updated_at,
		'REQ-' || r.number::text AS legacy_ref
	FROM "app"."requirement" AS r
	UNION ALL
	SELECT
		b.id,
		b.team_id,
		b.project_id,
		'bug'::text AS type,
		b.title,
		NULLIF(btrim(concat_ws(E'\n\n',
			E'## 现象\n\n' || b.phenomenon,
			E'## 预期行为\n\n' || b.expected_behavior,
			CASE
				WHEN b.reproduction_unknown THEN E'## 复现\n\n无法稳定复现'
				WHEN b.reproduction IS NOT NULL AND length(btrim(b.reproduction)) > 0 THEN E'## 复现\n\n' || b.reproduction
				ELSE NULL
			END,
			CASE
				WHEN (b.evidence_text IS NOT NULL AND length(btrim(b.evidence_text)) > 0)
					OR (b.evidence_url IS NOT NULL AND length(btrim(b.evidence_url)) > 0)
					THEN E'## 证据\n\n' || concat_ws(E'\n\n', NULLIF(btrim(b.evidence_text), ''), NULLIF(btrim(b.evidence_url), ''))
				ELSE NULL
			END
		)), '') AS description_markdown,
		CASE b.status
			WHEN 'pending' THEN 'todo'
			WHEN 'in_fix' THEN 'in_progress'
			WHEN 'in_regression' THEN 'in_review'
			WHEN 'resolved' THEN 'done'
			WHEN 'closed' THEN 'cancelled'
			ELSE 'todo'
		END AS status,
		COALESCE(b.fix_owner_user_id, b.regression_owner_user_id) AS assignee_user_id,
		COALESCE(
			(
				SELECT jsonb_agg(
					jsonb_build_object(
						'id', t.task->>'id',
						'title', t.task->>'title',
						'done', COALESCE((t.task->>'done')::boolean, false)
					)
				)
				FROM jsonb_array_elements(COALESCE(b.work_plan, '[]'::jsonb)) AS n(node)
				CROSS JOIN LATERAL jsonb_array_elements(COALESCE(n.node->'tasks', '[]'::jsonb)) AS t(task)
			),
			'[]'::jsonb
		) AS checklist,
		b.version,
		b.created_by_user_id,
		b.created_at,
		b.updated_at,
		'BUG-' || b.number::text AS legacy_ref
	FROM "app"."bug" AS b
),
numbered_items AS (
	SELECT
		*,
		ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at ASC, id ASC)::integer AS new_number
	FROM legacy_items
),
inserted_items AS (
	INSERT INTO "app"."work_item" (
		"id",
		"team_id",
		"project_id",
		"number",
		"type",
		"title",
		"description_markdown",
		"status",
		"assignee_user_id",
		"checklist",
		"version",
		"created_by_user_id",
		"created_at",
		"updated_at"
	)
	SELECT
		id,
		team_id,
		project_id,
		new_number,
		type,
		title,
		description_markdown,
		status,
		assignee_user_id,
		checklist,
		version,
		created_by_user_id,
		created_at,
		updated_at
	FROM numbered_items
	RETURNING "id"
)
INSERT INTO "app"."activity" (
	"id",
	"team_id",
	"project_id",
	"entity_type",
	"entity_id",
	"action",
	"actor_user_id",
	"changes",
	"created_at",
	"updated_at"
)
SELECT
	gen_random_uuid(),
	n.team_id,
	n.project_id,
	'work_item',
	n.id,
	'work_item_migrated',
	n.created_by_user_id,
	jsonb_build_object('legacyRef', n.legacy_ref, 'number', n.new_number),
	n.updated_at,
	n.updated_at
FROM numbered_items AS n
INNER JOIN inserted_items AS i ON i.id = n.id;
--> statement-breakpoint
WITH numbered_submissions AS (
	SELECT
		s.*,
		r.project_id,
		r.status AS requirement_status,
		ROW_NUMBER() OVER (PARTITION BY s.requirement_id ORDER BY s.created_at ASC, s.id ASC)::integer AS round,
		COUNT(*) OVER (PARTITION BY s.requirement_id)::integer AS total_rounds
	FROM "app"."requirement_test_submission" AS s
	INNER JOIN "app"."requirement" AS r ON r.id = s.requirement_id
)
INSERT INTO "app"."work_item_verification" (
	"id",
	"team_id",
	"project_id",
	"work_item_id",
	"round",
	"summary",
	"commits",
	"diff_stat",
	"checks",
	"attachment_ids",
	"verdict",
	"review_note",
	"submitted_by_user_id",
	"reviewed_by_user_id",
	"reviewed_at",
	"created_at",
	"updated_at"
)
SELECT
	s.id,
	s.team_id,
	s.project_id,
	s.requirement_id,
	s.round,
	s.scope_note,
	'[]'::jsonb,
	NULL,
	jsonb_build_array(
		jsonb_strip_nulls(jsonb_build_object(
			'name', '自测结论',
			'status', CASE s.self_test_result
				WHEN 'passed' THEN 'passed'
				WHEN 'has_failures' THEN 'failed'
				ELSE 'skipped'
			END,
			'note', s.self_test_note
		))
	),
	'[]'::jsonb,
	CASE
		WHEN s.requirement_status = 'passed' AND s.round = s.total_rounds THEN 'approved'
		ELSE 'pending'
	END,
	NULL,
	s.submitted_by_user_id,
	CASE
		WHEN s.requirement_status = 'passed' AND s.round = s.total_rounds THEN s.test_owner_user_id
		ELSE NULL
	END,
	CASE
		WHEN s.requirement_status = 'passed' AND s.round = s.total_rounds THEN s.updated_at
		ELSE NULL
	END,
	s.created_at,
	s.updated_at
FROM numbered_submissions AS s;
--> statement-breakpoint
INSERT INTO "app"."work_item_verification" (
	"id",
	"team_id",
	"project_id",
	"work_item_id",
	"round",
	"summary",
	"commits",
	"diff_stat",
	"checks",
	"attachment_ids",
	"verdict",
	"review_note",
	"submitted_by_user_id",
	"reviewed_by_user_id",
	"reviewed_at",
	"created_at",
	"updated_at"
)
SELECT
	g.id,
	g.team_id,
	b.project_id,
	g.bug_id,
	g.attempt,
	g.fix_summary,
	'[]'::jsonb,
	NULL,
	'[]'::jsonb,
	'[]'::jsonb,
	CASE g.result
		WHEN 'passed' THEN 'approved'
		WHEN 'failed' THEN 'rejected'
		WHEN 'withdrawn' THEN 'rejected'
		ELSE 'pending'
	END,
	g.failure_reason,
	g.fixer_user_id,
	CASE WHEN g.verified_at IS NOT NULL THEN g.verifier_user_id ELSE NULL END,
	g.verified_at,
	g.created_at,
	g.updated_at
FROM "app"."bug_regression" AS g
INNER JOIN "app"."bug" AS b ON b.id = g.bug_id;
--> statement-breakpoint
INSERT INTO "app"."work_item_link" (
	"id",
	"team_id",
	"project_id",
	"source_item_id",
	"target_item_id",
	"created_by_user_id",
	"created_at",
	"updated_at"
)
SELECT
	l.id,
	l.team_id,
	b.project_id,
	LEAST(l.bug_id, l.requirement_id),
	GREATEST(l.bug_id, l.requirement_id),
	l.created_by_user_id,
	l.created_at,
	l.updated_at
FROM "app"."bug_requirement_link" AS l
INNER JOIN "app"."bug" AS b ON b.id = l.bug_id
INNER JOIN "app"."requirement" AS r ON r.id = l.requirement_id
WHERE l.bug_id <> l.requirement_id
ON CONFLICT ("source_item_id", "target_item_id") DO NOTHING;
--> statement-breakpoint
UPDATE "app"."attachment"
SET
	"target_type" = CASE WHEN "target_type" IN ('requirement', 'bug') THEN 'work_item' ELSE "target_type" END,
	"stage" = CASE
		WHEN "file_name" LIKE '截图-%' OR "file_name" LIKE '测试报告-%' THEN 'verification'
		ELSE 'context'
	END,
	"kind" = CASE
		WHEN "file_name" LIKE '截图-%' OR COALESCE("content_type", '') LIKE 'image/%' THEN 'screenshot'
		WHEN COALESCE("content_type", '') LIKE 'video/%' THEN 'video'
		WHEN "file_name" LIKE '设计稿-%' OR lower("file_name") LIKE '%.html' OR lower("file_name") LIKE '%.htm' THEN 'design'
		WHEN "file_name" LIKE '测试报告-%' THEN 'report'
		ELSE 'other'
	END
WHERE "target_type" IN ('requirement', 'bug') OR "project_id" IS NOT NULL;
--> statement-breakpoint
UPDATE "app"."code_reference" SET "target_type" = 'work_item' WHERE "target_type" IN ('requirement', 'bug');--> statement-breakpoint
UPDATE "app"."build_record_target" SET "target_type" = 'work_item' WHERE "target_type" IN ('requirement', 'bug');--> statement-breakpoint
UPDATE "app"."comment" SET "entity_type" = 'work_item' WHERE "entity_type" IN ('requirement', 'bug');--> statement-breakpoint
UPDATE "app"."activity" SET "entity_type" = 'work_item' WHERE "entity_type" IN ('requirement', 'bug');--> statement-breakpoint
ALTER TABLE "app"."bug" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bug_collaborator" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bug_regression" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."bug_requirement_link" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."requirement" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."requirement_collaborator" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."requirement_owner" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."requirement_test_submission" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "app"."bug" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bug_collaborator" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bug_regression" CASCADE;--> statement-breakpoint
DROP TABLE "app"."bug_requirement_link" CASCADE;--> statement-breakpoint
DROP TABLE "app"."requirement" CASCADE;--> statement-breakpoint
DROP TABLE "app"."requirement_collaborator" CASCADE;--> statement-breakpoint
DROP TABLE "app"."requirement_owner" CASCADE;--> statement-breakpoint
DROP TABLE "app"."requirement_test_submission" CASCADE;--> statement-breakpoint
CREATE INDEX "idx_work_item_project_status" ON "app"."work_item" USING btree ("project_id","status","updated_at","id");--> statement-breakpoint
CREATE INDEX "idx_work_item_project_type" ON "app"."work_item" USING btree ("project_id","type","status","updated_at","id");--> statement-breakpoint
CREATE INDEX "idx_work_item_project_updated" ON "app"."work_item" USING btree ("project_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "idx_work_item_project_assignee" ON "app"."work_item" USING btree ("project_id","assignee_user_id");--> statement-breakpoint
CREATE INDEX "idx_work_item_team" ON "app"."work_item" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "idx_work_item_link_target" ON "app"."work_item_link" USING btree ("target_item_id");--> statement-breakpoint
CREATE INDEX "idx_work_item_verification_item" ON "app"."work_item_verification" USING btree ("work_item_id","round");--> statement-breakpoint
CREATE INDEX "idx_work_item_verification_project" ON "app"."work_item_verification" USING btree ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "app"."project" DROP COLUMN "work_item_templates";--> statement-breakpoint
ALTER TABLE "app"."activity" ADD CONSTRAINT "ck_activity_entity_type" CHECK ("app"."activity"."entity_type" in ('project', 'work_item', 'code_reference', 'team_member', 'team', 'project_service', 'build_record', 'build_artifact', 'service_run_version', 'pipeline_run', 'pipeline_node', 'external_review', 'release_result', 'credential', 'credential_grant', 'project_env_var', 'skill', 'agent_template', 'attachment', 'bot', 'bot_model_connection'));--> statement-breakpoint
ALTER TABLE "app"."attachment" ADD CONSTRAINT "ck_attachment_stage" CHECK ("app"."attachment"."stage" in ('context', 'verification'));--> statement-breakpoint
ALTER TABLE "app"."attachment" ADD CONSTRAINT "ck_attachment_kind" CHECK ("app"."attachment"."kind" in ('screenshot', 'video', 'design', 'report', 'other'));--> statement-breakpoint
ALTER TABLE "app"."attachment" ADD CONSTRAINT "ck_attachment_target" CHECK ((
    ("app"."attachment"."status" = 'temp' AND "app"."attachment"."target_type" IS NULL AND "app"."attachment"."target_id" IS NULL
      AND "app"."attachment"."bound_at" IS NULL)
    OR ("app"."attachment"."status" in ('bound', 'removed') AND (("app"."attachment"."project_id" IS NOT NULL AND "app"."attachment"."target_type" = 'work_item')
        OR ("app"."attachment"."conversation_id" IS NOT NULL AND "app"."attachment"."target_type" = 'bot_message'))
      AND "app"."attachment"."target_type" IS NOT NULL AND "app"."attachment"."target_id" IS NOT NULL AND "app"."attachment"."bound_at" IS NOT NULL)
  ));--> statement-breakpoint
ALTER TABLE "app"."build_record_target" ADD CONSTRAINT "ck_build_record_target_type" CHECK ("app"."build_record_target"."target_type" = 'work_item');--> statement-breakpoint
ALTER TABLE "app"."code_reference" ADD CONSTRAINT "ck_code_reference_target_type" CHECK ("app"."code_reference"."target_type" = 'work_item');--> statement-breakpoint
ALTER TABLE "app"."comment" ADD CONSTRAINT "ck_comment_entity_type" CHECK ("app"."comment"."entity_type" in ('project', 'work_item'));--> statement-breakpoint
COMMENT ON TABLE "app"."work_item" IS '统一事项记录项，合并需求（feature）、缺陷（bug）与杂项（chore）';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item"."number" IS '项目内统一递增编号，对应前端 #1、#2 展示';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item"."type" IS '事项类型：feature 需求、bug 缺陷、chore 杂项';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item"."status" IS '事项状态：todo 待办、in_progress 进行中、in_review 待验收、done 已完成、cancelled 已取消';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item"."assignee_user_id" IS '当前处理人用户标识，可为空';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item"."checklist" IS '轻量待办清单 JSON 数组：[{ id, title, done }]';--> statement-breakpoint
COMMENT ON TABLE "app"."work_item_verification" IS '事项验证与交付记录，按轮次沉淀真实 Git 提交、检查项与验收截图';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item_verification"."round" IS '同一事项内的验收提交轮次，从 1 递增';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item_verification"."commits" IS '从本地 Git 采集的提交列表：[{ sha, subject, pushed }]';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item_verification"."diff_stat" IS '从本地 Git 采集的改动文件统计摘要';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item_verification"."checks" IS '自动化与手工检查结果列表：[{ name, status, note? }]';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item_verification"."attachment_ids" IS '本轮验收关联的截图、录屏或测试报告附件 ID 列表';--> statement-breakpoint
COMMENT ON COLUMN "app"."work_item_verification"."verdict" IS '验收结论：pending 待验收、approved 已通过、rejected 已打回';--> statement-breakpoint
COMMENT ON TABLE "app"."work_item_link" IS '同项目事项间的对称关联，source_item_id < target_item_id';--> statement-breakpoint
COMMENT ON COLUMN "app"."attachment"."stage" IS '附件阶段：context 背景/设计稿，verification 验收证据';--> statement-breakpoint
COMMENT ON COLUMN "app"."attachment"."kind" IS '附件分类：screenshot 截图、video 录屏、design 设计稿、report 报告、other 其他';--> statement-breakpoint
COMMENT ON COLUMN "app"."attachment"."target_type" IS '绑定目标类型：work_item 事项、bot_message 会话消息；临时附件为空';
