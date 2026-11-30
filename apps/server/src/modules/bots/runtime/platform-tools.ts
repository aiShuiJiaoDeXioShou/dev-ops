import { randomUUID } from 'node:crypto'
import { Type } from 'typebox'
import { withBotActor, type BotActor } from '../../identity/identity.bot-delegation.ts'
import type { BotPlatformDomain } from '../bots.schema.ts'
import { redactChatContent } from './content.ts'
import { formatToolJson, type BotRuntimeServices, type BotRuntimeTool } from './tool-types.ts'

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function optStr(args: Record<string, unknown>, key: string): string | undefined {
  const value = str(args, key)
  return value.length > 0 ? value : undefined
}

function optNum(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : undefined
}

function runAsBot<T>(botActor: BotActor, fn: () => Promise<T>): Promise<T> {
  return withBotActor(botActor, fn)
}

async function wrapCall(botActor: BotActor, fn: () => Promise<unknown>) {
  try {
    const result = await runAsBot(botActor, fn)
    return { text: redactChatContent(formatToolJson(result)), isError: false }
  } catch (error) {
    const message = error instanceof Error ? error.message : '平台服务调用失败'
    return { text: redactChatContent(`操作失败：${message}`), isError: true }
  }
}

/**
 * 依据 Bot 已授权的业务域白名单构建 DevOps 平台工具集。
 * 所有调用在 `withBotActor` 作用域内直连平台领域服务，自动在活动日志中记录 `via_bot_id` 并复用触发人的权限校验。
 * @param services 平台领域服务集合。
 * @param botActor 绑定触发人与 Bot 标识的委托上下文。
 * @param enabledDomains 当前 Bot 启用的业务域白名单。
 * @returns 可直接注册到模型上下文与审批网关的工具数组。
 */
export function createPlatformTools(
  services: BotRuntimeServices,
  botActor: BotActor,
  enabledDomains: readonly BotPlatformDomain[],
): BotRuntimeTool[] {
  const allowed = new Set<BotPlatformDomain>(enabledDomains)
  const actor = botActor.user
  const teamId = botActor.teamId
  const tools: BotRuntimeTool[] = []

  if (allowed.has('projects')) {
    tools.push(
      {
        name: 'devops_list_projects',
        domain: 'projects',
        risk: 'read',
        description: '查询当前团队的项目列表，支持按名称搜索或状态筛选。',
        parameters: Type.Object({
          search: Type.Optional(Type.String({ description: '项目名称关键词' })),
          status: Type.Optional(Type.String({ description: '项目状态，例如 active/archived' })),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: () => '查询团队项目列表',
        execute: (args) =>
          wrapCall(botActor, () =>
            services.projects.listProjects(actor, teamId, {
              search: optStr(args, 'search'),
              status: optStr(args, 'status'),
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_get_project',
        domain: 'projects',
        risk: 'read',
        description: '读取指定项目的详细信息与统计概况。',
        parameters: Type.Object({ projectId: Type.String({ description: '项目 UUID' }) }),
        summarize: (args) => `查看项目 ${str(args, 'projectId')} 详情`,
        execute: (args) =>
          wrapCall(botActor, async () => {
            const projectId = str(args, 'projectId')
            const [detail, stats] = await Promise.all([
              services.projects.getProject(actor, projectId),
              services.projects.getStats(actor, projectId),
            ])
            return { project: detail, stats }
          }),
      },
      {
        name: 'devops_list_project_services',
        domain: 'projects',
        risk: 'read',
        description: '查询指定项目下定义的服务列表及其关联仓库。',
        parameters: Type.Object({ projectId: Type.String({ description: '项目 UUID' }) }),
        summarize: (args) => `查看项目 ${str(args, 'projectId')} 的服务列表`,
        execute: (args) => wrapCall(botActor, () => services.projects.listServices(actor, str(args, 'projectId'))),
      },
    )
  }

  if (allowed.has('requirements')) {
    tools.push(
      {
        name: 'devops_list_requirements',
        domain: 'requirements',
        risk: 'read',
        description: '查询项目需求列表，可按关键词、状态筛选。',
        parameters: Type.Object({
          projectId: Type.String({ description: '项目 UUID' }),
          search: Type.Optional(Type.String()),
          status: Type.Optional(Type.String()),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: (args) => `查询项目 ${str(args, 'projectId')} 的需求列表`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.workItems.listWorkItems(actor, str(args, 'projectId'), {
              type: 'feature',
              search: optStr(args, 'search'),
              status: optStr(args, 'status'),
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_get_requirement',
        domain: 'requirements',
        risk: 'read',
        description: '读取单条需求的完整详情（正文、验收记录、处理人、关联事项与评论）。',
        parameters: Type.Object({ requirementId: Type.String({ description: '需求事项 UUID' }) }),
        summarize: (args) => `查看需求 ${str(args, 'requirementId')} 详情`,
        execute: (args) =>
          wrapCall(botActor, async () => {
            const requirementId = str(args, 'requirementId')
            const [detail, comments] = await Promise.all([
              services.workItems.getWorkItem(actor, requirementId),
              services.workItems.listComments(actor, requirementId, 1, 20),
            ])
            return { requirement: detail, recentComments: comments.items }
          }),
      },
      {
        name: 'devops_create_requirement',
        domain: 'requirements',
        risk: 'write',
        description: '在指定项目中创建一条新需求事项（Markdown 格式）。',
        parameters: Type.Object({
          projectId: Type.String({ description: '项目 UUID' }),
          title: Type.String({ description: '需求标题' }),
          contentMarkdown: Type.String({ description: '需求说明正文（Markdown）' }),
          acceptanceCriteria: Type.Optional(Type.String({ description: '验收标准（可选，自动附加到正文）' })),
        }),
        summarize: (args) => `创建需求「${str(args, 'title').slice(0, 60)}」`,
        execute: (args) =>
          wrapCall(botActor, () => {
            const acceptance = optStr(args, 'acceptanceCriteria')
            const descriptionMarkdown = acceptance
              ? `${str(args, 'contentMarkdown')}\n\n## 验收标准\n${acceptance}`
              : str(args, 'contentMarkdown')
            return services.workItems.createWorkItem(actor, str(args, 'projectId'), {
              type: 'feature',
              title: str(args, 'title'),
              descriptionMarkdown,
              assigneeUserId: actor.id,
            })
          }),
      },
      {
        name: 'devops_update_requirement',
        domain: 'requirements',
        risk: 'write',
        description: '更新已有需求的标题或说明（需提供最新 version 乐观锁）。',
        parameters: Type.Object({
          requirementId: Type.String({ description: '需求事项 UUID' }),
          version: Type.Integer({ minimum: 1, description: '当前版本号' }),
          title: Type.Optional(Type.String()),
          contentMarkdown: Type.Optional(Type.String()),
        }),
        summarize: (args) => `更新需求 ${str(args, 'requirementId')}（版本 v${optNum(args, 'version') ?? '?'}）`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.workItems.updateWorkItem(actor, str(args, 'requirementId'), {
              version: optNum(args, 'version') ?? 1,
              ...(optStr(args, 'title') ? { title: optStr(args, 'title') } : {}),
              ...(optStr(args, 'contentMarkdown') ? { descriptionMarkdown: optStr(args, 'contentMarkdown') } : {}),
            }),
          ),
      },
      {
        name: 'devops_start_requirement_dev',
        domain: 'requirements',
        risk: 'write',
        description: '将待办需求流转为「进行中」。',
        parameters: Type.Object({
          requirementId: Type.String({ description: '需求事项 UUID' }),
          version: Type.Integer({ minimum: 1 }),
        }),
        summarize: (args) => `开始开发需求 ${str(args, 'requirementId')}`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.workItems.startWorkItem(actor, str(args, 'requirementId'), {
              version: optNum(args, 'version') ?? 1,
            }),
          ),
      },
      {
        name: 'devops_comment_requirement',
        domain: 'requirements',
        risk: 'write',
        description: '在指定需求下发表 Markdown 评论或进度记录。',
        parameters: Type.Object({
          requirementId: Type.String({ description: '需求事项 UUID' }),
          bodyMarkdown: Type.String({ description: '评论正文（Markdown）' }),
        }),
        summarize: (args) => `在需求 ${str(args, 'requirementId')} 下发表评论`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.workItems.addComment(actor, str(args, 'requirementId'), str(args, 'bodyMarkdown')),
          ),
      },
    )
  }

  if (allowed.has('bugs')) {
    tools.push(
      {
        name: 'devops_list_bugs',
        domain: 'bugs',
        risk: 'read',
        description: '查询项目的缺陷（Bug）事项列表，支持关键词和状态筛选。',
        parameters: Type.Object({
          projectId: Type.String({ description: '项目 UUID' }),
          search: Type.Optional(Type.String()),
          status: Type.Optional(Type.String()),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: (args) => `查询项目 ${str(args, 'projectId')} 的缺陷列表`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.workItems.listWorkItems(actor, str(args, 'projectId'), {
              type: 'bug',
              search: optStr(args, 'search'),
              status: optStr(args, 'status'),
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_get_bug',
        domain: 'bugs',
        risk: 'read',
        description: '读取单个 Bug 事项的详情、验证记录与评论。',
        parameters: Type.Object({ bugId: Type.String({ description: 'Bug 事项 UUID' }) }),
        summarize: (args) => `查看缺陷 ${str(args, 'bugId')} 详情`,
        execute: (args) =>
          wrapCall(botActor, async () => {
            const bugId = str(args, 'bugId')
            const [detail, comments] = await Promise.all([
              services.workItems.getWorkItem(actor, bugId),
              services.workItems.listComments(actor, bugId, 1, 20),
            ])
            return { bug: detail, recentComments: comments.items }
          }),
      },
      {
        name: 'devops_create_bug',
        domain: 'bugs',
        risk: 'write',
        description: '在项目中登记一条新 Bug 事项（含现象、预期行为和复现条件）。',
        parameters: Type.Object({
          projectId: Type.String({ description: '项目 UUID' }),
          title: Type.String({ description: 'Bug 标题' }),
          phenomenon: Type.String({ description: '问题现象' }),
          expectedBehavior: Type.String({ description: '预期行为' }),
          reproduction: Type.Optional(Type.String({ description: '复现步骤' })),
        }),
        summarize: (args) => `登记缺陷「${str(args, 'title').slice(0, 60)}」`,
        execute: (args) =>
          wrapCall(botActor, () => {
            const reproduction = optStr(args, 'reproduction') ?? '待补充'
            const descriptionMarkdown = [
              `## 问题现象\n${str(args, 'phenomenon')}`,
              `## 预期行为\n${str(args, 'expectedBehavior')}`,
              `## 复现条件\n${reproduction}`,
            ].join('\n\n')
            return services.workItems.createWorkItem(actor, str(args, 'projectId'), {
              type: 'bug',
              title: str(args, 'title'),
              descriptionMarkdown,
              assigneeUserId: actor.id,
            })
          }),
      },
      {
        name: 'devops_start_bug_fix',
        domain: 'bugs',
        risk: 'write',
        description: '将待办 Bug 事项流转为「进行中」。',
        parameters: Type.Object({
          bugId: Type.String({ description: 'Bug 事项 UUID' }),
          version: Type.Integer({ minimum: 1 }),
        }),
        summarize: (args) => `开始修复缺陷 ${str(args, 'bugId')}`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.workItems.startWorkItem(actor, str(args, 'bugId'), { version: optNum(args, 'version') ?? 1 }),
          ),
      },
      {
        name: 'devops_comment_bug',
        domain: 'bugs',
        risk: 'write',
        description: '在指定 Bug 下发表排查结论或修复说明评论。',
        parameters: Type.Object({
          bugId: Type.String({ description: 'Bug 事项 UUID' }),
          bodyMarkdown: Type.String({ description: '评论正文（Markdown）' }),
        }),
        summarize: (args) => `在缺陷 ${str(args, 'bugId')} 下发表评论`,
        execute: (args) =>
          wrapCall(botActor, () => services.workItems.addComment(actor, str(args, 'bugId'), str(args, 'bodyMarkdown'))),
      },
    )
  }

  if (allowed.has('code')) {
    tools.push(
      {
        name: 'devops_list_repositories',
        domain: 'code',
        risk: 'read',
        description: '查询项目已关联的 Git 代码仓库列表。',
        parameters: Type.Object({ projectId: Type.String({ description: '项目 UUID' }) }),
        summarize: (args) => `查看项目 ${str(args, 'projectId')} 的代码仓库`,
        execute: (args) =>
          wrapCall(botActor, () => services.code.listProjectRepositories(actor, str(args, 'projectId'))),
      },
      {
        name: 'devops_list_repo_tree',
        domain: 'code',
        risk: 'read',
        description: '浏览代码仓库指定分支和目录的文件树。',
        parameters: Type.Object({
          projectId: Type.String(),
          repositoryId: Type.String(),
          branch: Type.Optional(Type.String()),
          path: Type.Optional(Type.String()),
        }),
        summarize: (args) => `浏览仓库目录 ${optStr(args, 'path') ?? '/'}`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.code.listRepositoryTree(
              actor,
              str(args, 'projectId'),
              str(args, 'repositoryId'),
              optStr(args, 'branch'),
              optStr(args, 'path'),
            ),
          ),
      },
      {
        name: 'devops_read_repo_file',
        domain: 'code',
        risk: 'read',
        description: '读取代码仓库指定分支与路径的源文件内容。',
        parameters: Type.Object({
          projectId: Type.String(),
          repositoryId: Type.String(),
          path: Type.String({ description: '仓库内相对路径' }),
          branch: Type.Optional(Type.String()),
        }),
        summarize: (args) => `读取仓库文件 ${str(args, 'path')}`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.code.getRepositoryFile(actor, str(args, 'projectId'), str(args, 'repositoryId'), {
              path: str(args, 'path'),
              branch: optStr(args, 'branch'),
            }),
          ),
      },
      {
        name: 'devops_list_pull_requests',
        domain: 'code',
        risk: 'read',
        description: '查看代码仓库的 Pull Request 列表。',
        parameters: Type.Object({
          projectId: Type.String(),
          repositoryId: Type.String(),
          state: Type.Optional(Type.Union([Type.Literal('open'), Type.Literal('closed'), Type.Literal('all')])),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: () => '查看仓库 Pull Request 列表',
        execute: (args) =>
          wrapCall(botActor, () =>
            services.code.listRepositoryPullRequests(actor, str(args, 'projectId'), str(args, 'repositoryId'), {
              state: (optStr(args, 'state') as 'open' | 'closed' | 'all' | undefined) ?? 'open',
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_get_pull_request_diff',
        domain: 'code',
        risk: 'read',
        description: '读取指定 Pull Request 的代码变更 Diff 补丁。',
        parameters: Type.Object({
          projectId: Type.String(),
          repositoryId: Type.String(),
          number: Type.Integer({ minimum: 1, description: 'PR 编号' }),
        }),
        summarize: (args) => `读取 PR #${optNum(args, 'number') ?? '?'} 的代码 Diff`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.code.getRepositoryPullRequestDiff(
              actor,
              str(args, 'projectId'),
              str(args, 'repositoryId'),
              optNum(args, 'number') ?? 1,
            ),
          ),
      },
    )
  }

  if (allowed.has('pipeline')) {
    tools.push(
      {
        name: 'devops_list_workflows',
        domain: 'pipeline',
        risk: 'read',
        description: '列出项目仓库中的 CI/CD 流水线定义文件。',
        parameters: Type.Object({
          projectId: Type.String(),
          ref: Type.Optional(Type.String({ description: 'Git 分支名（可选）' })),
        }),
        summarize: (args) => `列出项目 ${str(args, 'projectId')} 的流水线定义`,
        execute: (args) =>
          wrapCall(botActor, () => services.pipeline.listWorkflows(actor, str(args, 'projectId'), optStr(args, 'ref'))),
      },
      {
        name: 'devops_list_pipeline_runs',
        domain: 'pipeline',
        risk: 'read',
        description: '查询项目的流水线运行记录，支持按状态筛选。',
        parameters: Type.Object({
          projectId: Type.String(),
          status: Type.Optional(Type.String()),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: (args) => `查询项目 ${str(args, 'projectId')} 的流水线运行记录`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.pipeline.listRuns(actor, str(args, 'projectId'), {
              status: optStr(args, 'status'),
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_get_pipeline_run',
        domain: 'pipeline',
        risk: 'read',
        description: '读取单次流水线运行的步骤与详细状态。',
        parameters: Type.Object({ runId: Type.String({ description: '流水线运行 UUID' }) }),
        summarize: (args) => `查看流水线运行 ${str(args, 'runId')} 详情`,
        execute: (args) => wrapCall(botActor, () => services.pipeline.getRun(actor, str(args, 'runId'))),
      },
      {
        name: 'devops_read_pipeline_logs',
        domain: 'pipeline',
        risk: 'read',
        description: '读取指定流水线运行（或某个步骤）的构建日志片段。',
        parameters: Type.Object({
          runId: Type.String({ description: '流水线运行 UUID' }),
          stepIndex: Type.Optional(Type.Integer({ minimum: 0 })),
          afterSeq: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
        }),
        summarize: (args) => `读取流水线 ${str(args, 'runId')} 日志`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.pipeline.readLogs(actor, str(args, 'runId'), {
              stepIndex: optNum(args, 'stepIndex'),
              afterSeq: optNum(args, 'afterSeq') ?? 0,
              limit: optNum(args, 'limit') ?? 50,
            }),
          ),
      },
      {
        name: 'devops_trigger_pipeline',
        domain: 'pipeline',
        risk: 'confirm',
        description: '手动触发一次指定项目与分支的流水线运行（高影响操作，默认需要人工审批）。',
        parameters: Type.Object({
          projectId: Type.String(),
          workflowPath: Type.String({ description: '如 .devops/workflows/ci.yml' }),
          ref: Type.String({ description: '目标分支或引用名' }),
        }),
        summarize: (args) => `触发流水线 ${str(args, 'workflowPath')}（分支 ${str(args, 'ref')}）`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.pipeline.triggerRun(actor, str(args, 'projectId'), {
              workflowPath: str(args, 'workflowPath'),
              ref: str(args, 'ref'),
              inputs: {},
              initiatorChannel: 'api',
              idempotencyKey: `bot-${botActor.runId}-${randomUUID().slice(0, 8)}`,
            }),
          ),
      },
      {
        name: 'devops_cancel_pipeline_run',
        domain: 'pipeline',
        risk: 'confirm',
        description: '取消正在运行或排队的流水线（高影响操作，默认需要人工审批）。',
        parameters: Type.Object({
          runId: Type.String({ description: '流水线运行 UUID' }),
          reason: Type.Optional(Type.String({ description: '取消原因' })),
        }),
        summarize: (args) => `取消流水线运行 ${str(args, 'runId')}`,
        execute: (args) =>
          wrapCall(botActor, () => services.pipeline.cancelRun(actor, str(args, 'runId'), optStr(args, 'reason'))),
      },
    )
  }

  if (allowed.has('delivery')) {
    tools.push(
      {
        name: 'devops_list_builds',
        domain: 'delivery',
        risk: 'read',
        description: '查询项目构建记录与产物状态。',
        parameters: Type.Object({
          projectId: Type.String(),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: (args) => `查看项目 ${str(args, 'projectId')} 的构建记录`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.delivery.listBuilds(actor, str(args, 'projectId'), {
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_list_run_versions',
        domain: 'delivery',
        risk: 'read',
        description: '查看指定服务在各环境（dev/test/staging/prod）当前运行的构建版本。',
        parameters: Type.Object({
          projectId: Type.String(),
          serviceId: Type.String(),
        }),
        summarize: (args) => `查看服务 ${str(args, 'serviceId')} 的环境运行版本`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.delivery.listRunVersions(actor, str(args, 'projectId'), str(args, 'serviceId')),
          ),
      },
      {
        name: 'devops_list_releases',
        domain: 'delivery',
        risk: 'read',
        description: '查询项目的发布记录与结果状态。',
        parameters: Type.Object({
          projectId: Type.String(),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: (args) => `查看项目 ${str(args, 'projectId')} 的发布记录`,
        execute: (args) =>
          wrapCall(botActor, () =>
            services.delivery.listReleases(actor, str(args, 'projectId'), {
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
    )
  }

  if (allowed.has('knowledge')) {
    tools.push(
      {
        name: 'devops_list_skills',
        domain: 'knowledge',
        risk: 'read',
        description: '检索团队知识库中维护的技能清单。',
        parameters: Type.Object({
          search: Type.Optional(Type.String()),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
        }),
        summarize: () => '检索团队知识库技能',
        execute: (args) =>
          wrapCall(botActor, () =>
            services.knowledge.listSkills(actor, teamId, {
              search: optStr(args, 'search'),
              page: optNum(args, 'page') ?? 1,
              pageSize: optNum(args, 'pageSize') ?? 20,
            }),
          ),
      },
      {
        name: 'devops_get_skill',
        domain: 'knowledge',
        risk: 'read',
        description: '读取指定团队技能的完整文档正文。',
        parameters: Type.Object({ skillId: Type.String({ description: '技能 UUID' }) }),
        summarize: (args) => `查看团队技能 ${str(args, 'skillId')}`,
        execute: (args) => wrapCall(botActor, () => services.knowledge.getSkill(actor, str(args, 'skillId'))),
      },
    )
  }

  return tools
}
