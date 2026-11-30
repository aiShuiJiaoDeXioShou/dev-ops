import { createIdempotencyKey, type ApiBody, type ApiQuery } from '@dev-ops/api-client'
import type { Command } from 'commander'
import { collectValues } from '../lib/api-command.ts'
import { businessContext, collectAllPages, printBusinessResult, readContent } from '../lib/command.ts'
import { resolvePagination } from '../lib/config.ts'
import type { CliContext } from '../lib/context.ts'
import { CliError } from '../lib/errors.ts'

type ListWorkItemsQuery = ApiQuery<'/api/v1/projects/{projectId}/work-items', 'get'>
type CreateWorkItemBody = ApiBody<'/api/v1/projects/{projectId}/work-items', 'post'>
type UpdateWorkItemBody = ApiBody<'/api/v1/work-items/{workItemId}/update', 'post'>
type SubmitVerificationBody = ApiBody<'/api/v1/work-items/{workItemId}/submit', 'post'>

const ITEM_TYPES = ['feature', 'bug', 'chore'] as const
const ITEM_STATUSES = ['todo', 'in_progress', 'in_review', 'done', 'cancelled'] as const
const ATTACHMENT_STAGES = ['context', 'verification'] as const

type ItemType = (typeof ITEM_TYPES)[number]
type ItemStatus = (typeof ITEM_STATUSES)[number]
type CheckStatus = 'passed' | 'failed' | 'skipped'

/** 解析事项类型，支持常见缩写 feat -> feature。 */
export function parseWorkItemType(raw: string): ItemType {
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'feat' || normalized === 'req' || normalized === 'requirement') return 'feature'
  if (normalized === 'feature' || normalized === 'bug' || normalized === 'chore') return normalized
  throw new CliError(`--type 必须是 ${ITEM_TYPES.join('、')}（或 feat）`, 2, { code: 'INVALID_OPTION' })
}

function parseStatus(raw: string): ItemStatus {
  const found = ITEM_STATUSES.find((item) => item === raw)
  if (!found) throw new CliError(`--status 必须是 ${ITEM_STATUSES.join('、')}`, 2, { code: 'INVALID_OPTION' })
  return found
}

function parseVersion(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CliError('--expected-version 必须是大于 0 的整数', 2, { code: 'INVALID_VERSION' })
  }
  return value
}

/**
 * 解析命令行检查项参数：`命令或名称:passed|failed|skipped[:说明]`。
 * @param entries 命令行重复传入的 `--check` 值。
 * @returns 符合接口契约的检查项数组。
 * @throws 格式或状态非法时抛出退出码 2 的 CliError。
 */
export function parseCheckArguments(entries: string[]): NonNullable<SubmitVerificationBody['checks']> {
  return entries.map((entry) => {
    const first = entry.indexOf(':')
    if (first <= 0) {
      throw new CliError(`--check 格式应为 "<名称>:<passed|failed|skipped>[:说明]"：${entry}`, 2, {
        code: 'INVALID_CHECK',
      })
    }
    const name = entry.slice(0, first).trim()
    const rest = entry.slice(first + 1)
    const second = rest.indexOf(':')
    const rawStatus = (second < 0 ? rest : rest.slice(0, second)).trim().toLowerCase()
    const note = second < 0 ? undefined : rest.slice(second + 1).trim()
    const statusMap: Record<string, CheckStatus> = {
      pass: 'passed',
      passed: 'passed',
      fail: 'failed',
      failed: 'failed',
      skip: 'skipped',
      skipped: 'skipped',
    }
    const status = statusMap[rawStatus]
    if (!name || !status) {
      throw new CliError(`--check 状态必须为 passed、failed 或 skipped：${entry}`, 2, { code: 'INVALID_CHECK' })
    }
    return { name, status, ...(note ? { note } : {}) }
  })
}

function parseChecklistJson(raw: string): NonNullable<CreateWorkItemBody['checklist']> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new CliError('--checklist-file 内容不是合法 JSON', 2, { code: 'INVALID_JSON' })
  }
  if (!Array.isArray(parsed)) throw new CliError('checklist 必须是 JSON 数组', 2, { code: 'INVALID_JSON' })
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== 'object')
      throw new CliError(`清单第 ${index + 1} 项不是对象`, 2, { code: 'INVALID_JSON' })
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `c${index + 1}`
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    if (!title) throw new CliError(`清单第 ${index + 1} 项缺少 title`, 2, { code: 'INVALID_JSON' })
    return { id, title, done: Boolean(record.done) }
  })
}

function writeOpts(globals: { idempotencyKey?: string }) {
  return { idempotencyKey: globals.idempotencyKey ?? createIdempotencyKey() }
}

/**
 * 注册统一事项管理命令 `devops item`，涵盖列表、详情、创建、编辑、流转、验证提交、验收评审与评论活动。
 * @param program CLI 根命令。
 * @param context CLI 输入输出上下文。
 */
export function registerItemCommands(program: Command, context: CliContext): void {
  const item = program.command('item').description('管理项目统一事项（需求、Bug 与杂项）')

  item
    .command('list')
    .description('列出项目事项，支持类型、状态、处理人、搜索与分页')
    .requiredOption('--project <projectId>', '项目标识')
    .option('--type <type>', '类型筛选：feature、bug、chore（支持 feat）')
    .option('--status <status>', `状态筛选：${ITEM_STATUSES.join('、')}`)
    .option('--search <keyword>', '按标题、正文或 #编号搜索')
    .option('--assignee <userId>', '按处理人筛选')
    .option('--assignee-unavailable', '仅看处理人已失效的事项')
    .action(
      async (
        options: {
          project: string
          type?: string
          status?: string
          search?: string
          assignee?: string
          assigneeUnavailable?: boolean
        },
        command: Command,
      ) => {
        const business = await businessContext(command, context)
        const pagination = resolvePagination(business.globals)
        const query: ListWorkItemsQuery = {
          ...(options.type ? { type: parseWorkItemType(options.type) } : {}),
          ...(options.status ? { status: parseStatus(options.status) } : {}),
          ...(options.search ? { search: options.search } : {}),
          ...(options.assignee ? { assigneeId: options.assignee } : {}),
          ...(options.assigneeUnavailable ? { assigneeUnavailable: true } : {}),
          page: pagination.page,
          pageSize: pagination.pageSize,
        }
        const result = pagination.all
          ? await collectAllPages((page) => business.client.listWorkItems(options.project, { ...query, page }))
          : await business.client.listWorkItems(options.project, query)
        printBusinessResult(context, business.globals, result, true)
      },
    )

  item
    .command('get')
    .description('查询事项详情、验收记录与关联信息')
    .argument('<workItemId>', '事项 UUID')
    .action(async (workItemId: string, _options: unknown, command: Command) => {
      const business = await businessContext(command, context)
      printBusinessResult(context, business.globals, await business.client.getWorkItem(workItemId))
    })

  item
    .command('create')
    .description('创建事项记录项，可选 --start 直接进入进行中')
    .requiredOption('--project <projectId>', '所属项目标识')
    .requiredOption('--title <title>', '事项标题')
    .option('--type <type>', '事项类型：feature、bug、chore（默认 feature）', 'feature')
    .option('--body <markdown>', 'Markdown 正文（简短内容）')
    .option('--content-file <path>', 'Markdown 正文文件；使用 - 从标准输入读取')
    .option('--start', '创建后直接进入进行中')
    .option('--assignee <userId>', '指定处理人用户标识')
    .option('--checklist-file <path>', '待办清单 JSON 文件')
    .option('--attachment <attachmentId>', '初始绑定附件 ID，可重复', collectValues, [])
    .option('--link <workItemId>', '初始关联的同项目事项 ID，可重复', collectValues, [])
    .action(
      async (
        options: {
          project: string
          title: string
          type: string
          body?: string
          contentFile?: string
          start?: boolean
          assignee?: string
          checklistFile?: string
          attachment: string[]
          link: string[]
        },
        command: Command,
      ) => {
        const business = await businessContext(command, context)
        const descriptionMarkdown = options.contentFile ? await readContent(options.contentFile, context) : options.body
        const checklist = options.checklistFile
          ? parseChecklistJson(await readContent(options.checklistFile, context))
          : undefined
        const body: CreateWorkItemBody = {
          type: parseWorkItemType(options.type),
          title: options.title,
          ...(descriptionMarkdown !== undefined ? { descriptionMarkdown } : {}),
          ...(options.start ? { status: 'in_progress' } : {}),
          ...(options.assignee ? { assigneeUserId: options.assignee } : {}),
          ...(checklist ? { checklist } : {}),
          ...(options.attachment.length > 0 ? { attachmentIds: options.attachment } : {}),
          ...(options.link.length > 0 ? { linkedItemIds: options.link } : {}),
        }
        const result = await business.client.createWorkItem(options.project, body, writeOpts(business.globals))
        printBusinessResult(context, business.globals, result)
      },
    )

  item
    .command('update')
    .description('更新事项标题、类型、正文、处理人、待办清单或附件')
    .argument('<workItemId>', '事项 UUID')
    .option('--type <type>', '更新类型：feature、bug、chore')
    .option('--title <title>', '更新标题')
    .option('--body <markdown>', '更新正文（传空字符串清空）')
    .option('--content-file <path>', '从文件或标准输入读取正文')
    .option('--assignee <userId>', '指定处理人（传空字符串清空）')
    .option('--checklist-file <path>', '替换待办清单 JSON 文件')
    .option('--add-attachment <attachmentId>', '增量追加临时附件 ID，可重复', collectValues, [])
    .option('--stage <stage>', `增量附件所属阶段：${ATTACHMENT_STAGES.join('、')}`, 'context')
    .option('--expected-version <n>', '期望版本号')
    .action(
      async (
        workItemId: string,
        options: {
          type?: string
          title?: string
          body?: string
          contentFile?: string
          assignee?: string
          checklistFile?: string
          addAttachment: string[]
          stage: string
          expectedVersion?: string
        },
        command: Command,
      ) => {
        const business = await businessContext(command, context)
        const expectedVersion = parseVersion(options.expectedVersion)
        const version = expectedVersion ?? (await business.client.getWorkItem(workItemId)).data.version
        const descriptionMarkdown = options.contentFile ? await readContent(options.contentFile, context) : options.body
        const checklist = options.checklistFile
          ? parseChecklistJson(await readContent(options.checklistFile, context))
          : undefined
        const addAttachmentStage = ATTACHMENT_STAGES.find((value) => value === options.stage)
        if (!addAttachmentStage) {
          throw new CliError(`--stage 必须是 ${ATTACHMENT_STAGES.join('、')}`, 2, { code: 'INVALID_OPTION' })
        }
        const body: UpdateWorkItemBody = {
          version,
          ...(options.type ? { type: parseWorkItemType(options.type) } : {}),
          ...(options.title !== undefined ? { title: options.title } : {}),
          ...(descriptionMarkdown !== undefined
            ? { descriptionMarkdown: descriptionMarkdown === '' ? null : descriptionMarkdown }
            : {}),
          ...(options.assignee !== undefined
            ? { assigneeUserId: options.assignee === '' ? null : options.assignee }
            : {}),
          ...(checklist ? { checklist } : {}),
          ...(options.addAttachment.length > 0 ? { addAttachmentIds: options.addAttachment, addAttachmentStage } : {}),
        }
        const result = await business.client.updateWorkItem(workItemId, body, writeOpts(business.globals))
        printBusinessResult(context, business.globals, result)
      },
    )

  item
    .command('start')
    .description('开始处理待办事项')
    .argument('<workItemId>', '事项 UUID')
    .option('--expected-version <n>', '期望版本号')
    .action(async (workItemId: string, options: { expectedVersion?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const version =
        parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
      const result = await business.client.startWorkItem(workItemId, { version }, writeOpts(business.globals))
      printBusinessResult(context, business.globals, result)
    })

  item
    .command('submit')
    .description('提交改动说明、检查项与测试截图并进入待验收')
    .argument('<workItemId>', '事项 UUID')
    .requiredOption('--summary <text>', '改动与验证摘要')
    .option('--check <entry>', '检查项：<名称>:<passed|failed|skipped>[:说明]，可重复', collectValues, [])
    .option('--attachment <attachmentId>', '本轮验证附件 ID，可重复', collectValues, [])
    .option('--diff-stat <text>', 'Git 改动统计文本')
    .option('--draft', '只沉淀验证记录，不切至待验收')
    .option('--expected-version <n>', '期望版本号')
    .action(
      async (
        workItemId: string,
        options: {
          summary: string
          check: string[]
          attachment: string[]
          diffStat?: string
          draft?: boolean
          expectedVersion?: string
        },
        command: Command,
      ) => {
        const business = await businessContext(command, context)
        const version =
          parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
        const body: SubmitVerificationBody = {
          version,
          summary: options.summary,
          ...(options.check.length > 0 ? { checks: parseCheckArguments(options.check) } : {}),
          ...(options.attachment.length > 0 ? { attachmentIds: options.attachment } : {}),
          ...(options.diffStat ? { diffStat: options.diffStat } : {}),
          ...(options.draft ? { draft: true } : {}),
        }
        const result = await business.client.submitWorkItemVerification(workItemId, body, writeOpts(business.globals))
        printBusinessResult(context, business.globals, result)
      },
    )

  item
    .command('review')
    .description('验收通过或打回修改')
    .argument('<workItemId>', '事项 UUID')
    .requiredOption('--decision <decision>', '验收结论：approve 或 reject')
    .option('--note <text>', '验收备注（打回时必填，通过时可选）')
    .option('--expected-version <n>', '期望版本号')
    .action(
      async (
        workItemId: string,
        options: { decision: string; note?: string; expectedVersion?: string },
        command: Command,
      ) => {
        if (options.decision !== 'approve' && options.decision !== 'reject') {
          throw new CliError('--decision 必须是 approve 或 reject', 2, { code: 'INVALID_OPTION' })
        }
        const business = await businessContext(command, context)
        const version =
          parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
        const result = await business.client.reviewWorkItem(
          workItemId,
          { version, decision: options.decision, ...(options.note ? { note: options.note } : {}) },
          writeOpts(business.globals),
        )
        printBusinessResult(context, business.globals, result)
      },
    )

  item
    .command('reopen')
    .description('重新打开已完成或待验收事项')
    .argument('<workItemId>', '事项 UUID')
    .option('--reason <text>', '操作说明（可选）')
    .option('--expected-version <n>', '期望版本号')
    .action(async (workItemId: string, options: { reason?: string; expectedVersion?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const version =
        parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
      const body = { version, ...(options.reason ? { reason: options.reason } : {}) }
      const result = await business.client.reopenWorkItem(workItemId, body, writeOpts(business.globals))
      printBusinessResult(context, business.globals, result)
    })

  item
    .command('cancel')
    .description('取消事项')
    .argument('<workItemId>', '事项 UUID')
    .option('--reason <text>', '操作说明（可选）')
    .option('--expected-version <n>', '期望版本号')
    .action(async (workItemId: string, options: { reason?: string; expectedVersion?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const version =
        parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
      const body = { version, ...(options.reason ? { reason: options.reason } : {}) }
      const result = await business.client.cancelWorkItem(workItemId, body, writeOpts(business.globals))
      printBusinessResult(context, business.globals, result)
    })

  item
    .command('restore')
    .description('恢复已取消事项')
    .argument('<workItemId>', '事项 UUID')
    .option('--reason <text>', '操作说明（可选）')
    .option('--expected-version <n>', '期望版本号')
    .action(async (workItemId: string, options: { reason?: string; expectedVersion?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const version =
        parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
      const body = { version, ...(options.reason ? { reason: options.reason } : {}) }
      const result = await business.client.restoreWorkItem(workItemId, body, writeOpts(business.globals))
      printBusinessResult(context, business.globals, result)
    })

  item
    .command('link')
    .description('关联同项目其他事项')
    .argument('<workItemId>', '事项 UUID')
    .requiredOption('--target <targetItemId>', '要关联的事项 UUID')
    .option('--expected-version <n>', '期望版本号')
    .action(async (workItemId: string, options: { target: string; expectedVersion?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const version =
        parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
      const result = await business.client.linkWorkItem(
        workItemId,
        { version, targetItemId: options.target },
        writeOpts(business.globals),
      )
      printBusinessResult(context, business.globals, result)
    })

  item
    .command('unlink')
    .description('解除两个事项之间的关联')
    .argument('<workItemId>', '事项 UUID')
    .requiredOption('--target <targetItemId>', '要解除关联的事项 UUID')
    .option('--expected-version <n>', '期望版本号')
    .action(async (workItemId: string, options: { target: string; expectedVersion?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const version =
        parseVersion(options.expectedVersion) ?? (await business.client.getWorkItem(workItemId)).data.version
      const result = await business.client.unlinkWorkItem(
        workItemId,
        options.target,
        { version },
        writeOpts(business.globals),
      )
      printBusinessResult(context, business.globals, result)
    })

  const comment = item.command('comment').description('查看或发表事项评论')
  comment
    .command('list')
    .description('列出事项评论')
    .argument('<workItemId>', '事项 UUID')
    .action(async (workItemId: string, _options: unknown, command: Command) => {
      const business = await businessContext(command, context)
      const pagination = resolvePagination(business.globals)
      const result = pagination.all
        ? await collectAllPages((page) =>
            business.client.listWorkItemComments(workItemId, { page, pageSize: pagination.pageSize }),
          )
        : await business.client.listWorkItemComments(workItemId, {
            page: pagination.page,
            pageSize: pagination.pageSize,
          })
      printBusinessResult(context, business.globals, result, true)
    })

  comment
    .command('add')
    .description('发表事项评论')
    .argument('<workItemId>', '事项 UUID')
    .option('--body <markdown>', '评论正文')
    .option('--content-file <path>', '评论正文文件；使用 - 从标准输入读取')
    .action(async (workItemId: string, options: { body?: string; contentFile?: string }, command: Command) => {
      const business = await businessContext(command, context)
      const bodyMarkdown = options.contentFile ? await readContent(options.contentFile, context) : (options.body ?? '')
      if (!bodyMarkdown.trim()) throw new CliError('评论正文不能为空', 2, { code: 'EMPTY_COMMENT' })
      const result = await business.client.addWorkItemComment(workItemId, { bodyMarkdown }, writeOpts(business.globals))
      printBusinessResult(context, business.globals, result)
    })

  item
    .command('activities')
    .description('读取事项操作活动记录')
    .argument('<workItemId>', '事项 UUID')
    .action(async (workItemId: string, _options: unknown, command: Command) => {
      const business = await businessContext(command, context)
      const pagination = resolvePagination(business.globals)
      const result = pagination.all
        ? await collectAllPages((page) =>
            business.client.listWorkItemActivities(workItemId, { page, pageSize: pagination.pageSize }),
          )
        : await business.client.listWorkItemActivities(workItemId, {
            page: pagination.page,
            pageSize: pagination.pageSize,
          })
      printBusinessResult(context, business.globals, result, true)
    })
}
