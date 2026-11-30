# 云端 GrokBot 执行与平台调度架构

**Bot 模块按云端 GrokBot 范式原生重构（参考 MIT 协议的 `nickvasilescu/orgo-teammates` 架构模式），移除 `packages/devops-bot` 独立子模块与 `pi-coding-agent` 重内核；运行时收编进 `apps/server/src/modules/bots/runtime/`，直接基于 `@earendil-works/pi-ai` 构建轻量 Agent Loop，通过白名单领域工具层直接调度 DevOps 平台业务能力。**

## 1. 核心产品原语与边界

1. **Bot（永续数字同事）**
   - 团队级智能体配置：名称、头像、职责、系统指令、负责人、模型连接与模型、思考等级（`thinking_level`）、默认审批模式（`approval_mode`: `ask | never`）、允许调用的 DevOps 平台能力域（`enabled_domains`）与关联团队 Skills。
   - 支持启停与**软删除**（`deleted_at`）；活跃 Bot 名称按团队唯一（部分唯一索引）。
2. **Chat（只有 DM 和 Group，无线程、无分叉、无消息分支树）**
   - **私聊（DM）**：每个成员 × 每个 Bot 唯一一条永续线性时间线（部分唯一索引保证不重复）。提供「开启新上下文」递增 `generation` 并追加分割线行；界面仍保留完整历史，模型仅读取当前 `generation` 内的记录。
   - **群组（Group）**：支持改名、指令、成员增删、归档与**删除**。`@` 指定的 Bot 顺序响应；未 `@` 时由默认 Bot（或群内最多 3 位 Bot）响应，无需发言的 Bot 可调用 `stay_silent` 静默跳过，不做多跳递归接力。
3. **单源 Transcript Rows + 单连接 SSE**
   - 统一使用 `bot_chat_row` 保存对话消息、工具调用、非阻塞审批卡片、隐形子代理进展、例程事件、上下文分割线和系统通知。UI 与 LLM 共用同一数据源，彻底移除 `bot_session`、`bot_session_entry`、`bot_event`、`room-sync` 与损坏重播机制。
   - `GET /api/v1/teams/:teamId/bot-stream` 作为已登记的 SSE 显式例外（鉴权失败仍返回 HTTP 200 + 统一信封；鉴权通过后返回 `text/event-stream`），结合 PostgreSQL `LISTEN/NOTIFY` 与 `updated_seq` 游标实现跨进程低延迟流式推送与断线补齐。
4. **白名单 DevOps 平台工具层 + 非阻塞审批卡片**
   - 废除 `platform_api_search`、`platform_api_call`、`bots.api-denylist`、`api-scope` 与 worker 内嵌 `apiApp.inject()`。
   - 统一由 `PlatformToolRegistry` 以白名单方式注册面向 LLM 的高语义领域工具（`projects`、`requirements`、`bugs`、`code`、`pipeline`、`delivery`、`knowledge`），直接以触发人 `SessionUser` + `viaBotId` 调用对应业务模块 Service，复用全部权限、团队边界与活动审计。
   - 工具分 `read`、`write`、`confirm` 三级风险：`read` 自动放行；`write` / `confirm` 命中审批规则时，在对话中插入非阻塞 `approval_card` 并将运行置为 `waiting_approval`（释放会话串行锁，**不阻塞用户继续聊天**）。用户可选择「允许一次」「对该 Bot 始终允许（写入 `bot_tool_policy`）」「拒绝」，批准后恢复执行。
5. **后台隐形 Subagent**
   - 主 Bot 可调用 `spawn_subagent` 派生后台隐形子运行（`run_mode = 'subagent'`, `parent_run_id`），继承触发人权限与审批策略，不创建左侧聊天条目、不阻塞主对话；完成后把结果回写主聊天流并触发主 Bot 汇总。单次运行最多同时 4 个活跃子代理，禁止子代理递归嵌套。
6. **Routines（定时 Cron + 平台事件例程）**
   - 支持标准 5 段 Cron 定时（带时区）与 DevOps 平台事件触发（`pipeline.run.failed`、`pipeline.run.succeeded`、`bug.created`、`requirement.submitted_for_test`）。
   - 执行模式分 `alongside`（旁路并发执行并回贴结果）与 `in_chat`（顺着目标对话串行执行），同时支持在聊天里由 Bot 直接创建或启停例程。
7. **精简长期记忆（Memory）**
   - 保留 `bot_memory`（`bot` 笔记与 `user` 画像），总字符受控注入系统提示；Bot 在对话中通过 `memory_remember` / `memory_recall` / `memory_forget` 自管，成员与管理员在页面直接维护，去掉后台定时记忆整理作业。

## 2. 数据表清单

| 表名 | 角色 |
| --- | --- |
| `bot`、`bot_skill` | 智能体配置、能力域、审批模式、软删除与技能关联 |
| `bot_model_connection`、`bot_login_session`、`bot_model_catalog` | 团队模型连接（API Key / OAuth）、订阅登录会话与模型目录（复用） |
| `team_bot_context`、`bot_prompt_template`、`bot_mcp_server`、`team_bot_budget`、`bot_usage_daily` | 团队上下文、提示模板、远程 MCP、预算与用量统计（复用） |
| `bot_chat`、`bot_chat_member` | 唯一 DM（含 `generation` 与轻量摘要）及可归档/删除的群组与成员关系 |
| `bot_chat_row` | 单源对话记录（`seq`、`updated_seq`、`generation`、`kind`、`body`） |
| `bot_run` | 运行队列、租约、隐形 Subagent、Routine 执行及审批挂起状态 |
| `bot_approval`、`bot_tool_policy` | 非阻塞审批卡片与 Bot 级工具白名单/黑名单策略 |
| `bot_routine` | Cron 定时与 DevOps 平台事件例程配置及调度游标 |
| `bot_memory` | 归属 Bot 的精简长期记忆（含来源聊天与来源成员） |

## 3. 进程与依赖边界

- **依赖边界**：只有 `apps/server/src/modules/bots/runtime/` 与 `apps/server/src/entrypoints/bot-worker.ts` 允许导入 `@earendil-works/pi-*`，由 `tooling/dependency-rules.mjs` 静态校验。
- **进程模型**：`apps/server/src/entrypoints/http.ts` 负责对外 API、SSE 推送与平台事件入队；`apps/server/src/entrypoints/bot-worker.ts` 负责领取 `bot_run`、执行 `pi-ai` Agent Loop、调度 Cron Routines 与处理 OAuth 登录；`apps/server/src/entrypoints/worker.ts` 负责超时租约与审批过期收口。
