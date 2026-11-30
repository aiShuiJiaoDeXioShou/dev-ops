import { openAsBlob } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Command } from 'commander'

import { collectValues } from '../lib/api-command.ts'
import {
  businessContext,
  collectAllPages,
  globalsOf,
  readContent,
  resolveTeamId,
  type BusinessCommandContext,
} from '../lib/command.ts'
import type { CliContext } from '../lib/context.ts'
import { CliError } from '../lib/errors.ts'
import {
  gitCommitsSince,
  gitDiffStat,
  gitDirtyFiles,
  gitHead,
  gitRemoteUrl,
  gitUnpushedShas,
  normalizeRepositoryUrl,
} from '../lib/git.ts'
import { humanText, printSuccess } from '../lib/output.ts'
import {
  clearWorkBinding,
  formatWorkItemRef,
  readWorkBinding,
  requireTrackedBinding,
  writeWorkBinding,
  type TrackedBinding,
} from '../lib/work-binding.ts'
import {
  computeWorkGaps,
  fetchWorkItem,
  isCommitLinked,
  workWriteOptions,
  type WorkCommitView,
  type WorkItemSnapshot,
} from '../lib/work-item.ts'
import { parseCheckArguments, parseWorkItemType } from './item.ts'

/** 组合命令没有单一服务端请求，JSON 信封使用固定的本地请求标识。 */
const LOCAL_REQUEST_ID = 'local'

/** 已完结事项不能直接绑定，需要先重开或恢复。 */
const CLOSED_STATUSES: ReadonlySet<string> = new Set(['done', 'cancelled'])

const ATTACHMENT_STAGES = ['context', 'verification'] as const
const ATTACHMENT_KINDS = ['screenshot', 'video', 'design', 'report', 'other'] as const
type AttachmentStage = (typeof ATTACHMENT_STAGES)[number]
type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.json': 'application/json',
  '.csv': 'text/csv',
}

interface StartOptions {
  project?: string
  repository?: string
  new?: string
  body?: string
  contentFile?: string
  skip?: string
  untracked?: string
}

interface StatusOptions {
  local?: boolean
}

interface AttachOptions {
  stage: string
  kind?: string
  note?: string
}

interface LogOptions {
  contentFile?: string
}

interface LinkOptions {
  pr: string[]
}

interface SubmitOptions {
  summary?: string
  check: string[]
  attach: string[]
  pr: string[]
  draft?: boolean
}

type WorkItemReference = { number: number } | { id: string }

/** `work status` 输出；hooks 依赖该结构，字段调整需同步 tooling/agent-hooks。 */
export interface WorkStatusView {
  binding: 'none' | 'untracked' | 'tracked'
  reason?: string
  item?: Pick<WorkItemSnapshot, 'id' | 'ref' | 'type' | 'title' | 'status' | 'version' | 'projectId'>
  attachmentCount?: number
  verificationCount?: number
  commits?: WorkCommitView[]
  dirtyFiles?: string[]
  gaps: Array<{ code: string; blocking: boolean; message: string }>
}

function cwdOf(context: CliContext): string {
  return context.cwd ?? process.cwd()
}

function requireText(value: string | undefined, message: string): string {
  const text = value?.trim()
  if (!text) throw new CliError(message, 2, { code: 'INVALID_ARGUMENTS' })
  return text
}

function print(context: CliContext, command: Command, data: unknown, render: (data: unknown) => string = humanText) {
  printSuccess({ json: globalsOf(command).json === true, stdout: context.stdout }, data, LOCAL_REQUEST_ID, render)
}

function inferAttachmentKind(filePath: string, explicit?: string): AttachmentKind {
  if (explicit) {
    const matched = ATTACHMENT_KINDS.find((item) => item === explicit)
    if (!matched) {
      throw new CliError(`--kind 可选值：${ATTACHMENT_KINDS.join('、')}`, 2, { code: 'INVALID_ARGUMENTS' })
    }
    return matched
  }
  const ext = extname(filePath).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext)) return 'screenshot'
  if (['.mp4', '.webm', '.mov'].includes(ext)) return 'video'
  if (['.html', '.htm', '.svg'].includes(ext)) return 'design'
  if (['.pdf', '.md', '.txt', '.log', '.json', '.csv'].includes(ext)) return 'report'
  return 'other'
}

/**
 * 解析事项引用：`#12`、`12` 或 UUID。
 * @param value 命令参数。
 * @returns 事项编号或标识。
 * @throws 格式不合法时抛出退出码 2 的 CliError。
 */
export function parseWorkItemReference(value: string): WorkItemReference {
  const trimmed = value.trim()
  const numbered = /^#?(\d+)$/.exec(trimmed)
  if (numbered) {
    const number = Number(numbered[1])
    if (Number.isSafeInteger(number) && number > 0) return { number }
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return { id: trimmed }
  }
  throw new CliError('事项引用格式应为 #<编号>、<编号> 或 UUID', 2, { code: 'INVALID_WORK_ITEM_REF' })
}

async function resolveProjectRepository(
  context: CliContext,
  business: BusinessCommandContext,
  options: { project?: string; repository?: string },
): Promise<{ projectId: string; repositoryId: string }> {
  const remote = normalizeRepositoryUrl(await gitRemoteUrl(cwdOf(context)))
  let projectIds: string[]
  if (options.project) {
    projectIds = [options.project]
  } else {
    const teamId = await resolveTeamId(context, business)
    const projects = await collectAllPages((page) =>
      business.client.listProjects(teamId, { page, pageSize: 100, status: 'active' }),
    )
    projectIds = projects.data.items.map((project) => project.id)
  }
  const matches: Array<{ projectId: string; repositoryId: string }> = []
  for (const projectId of projectIds) {
    const { data } = await business.client.listProjectRepositories(projectId)
    for (const repository of data) {
      const isSelected = options.repository
        ? repository.id === options.repository
        : normalizeRepositoryUrl(repository.webUrl) === remote
      if (isSelected) matches.push({ projectId, repositoryId: repository.id })
    }
  }
  const [match] = matches
  if (match && matches.length === 1) return match
  if (matches.length === 0) {
    throw new CliError(`没有项目关联当前仓库 ${remote}；请用 --project 与 --repository 指定`, 1, {
      code: 'WORK_PROJECT_NOT_FOUND',
    })
  }
  throw new CliError(
    `多个项目关联当前仓库，请用 --project 指定：${matches.map((item) => item.projectId).join('、')}`,
    2,
    { code: 'WORK_PROJECT_AMBIGUOUS' },
  )
}

async function resolveWorkItem(
  business: BusinessCommandContext,
  projectId: string,
  reference: WorkItemReference,
): Promise<WorkItemSnapshot> {
  let itemId: string | undefined
  if ('id' in reference) {
    itemId = reference.id
  } else {
    const { data } = await business.client.listWorkItems(projectId, {
      search: `#${reference.number}`,
      page: 1,
      pageSize: 100,
    })
    itemId = data.items.find((item) => item.number === reference.number)?.id
  }
  const label = 'id' in reference ? reference.id : formatWorkItemRef(reference.number)
  if (itemId === undefined) {
    throw new CliError(`项目内找不到事项 ${label}`, 1, { code: 'WORK_ITEM_NOT_FOUND' })
  }
  const item = await fetchWorkItem(business, itemId)
  if (item.projectId !== projectId) {
    throw new CliError(`事项 ${label} 不属于当前仓库关联的项目`, 1, { code: 'WORK_ITEM_NOT_FOUND' })
  }
  return item
}

async function collectWorkProgress(context: CliContext, business: BusinessCommandContext, binding: TrackedBinding) {
  const cwd = cwdOf(context)
  const item = await fetchWorkItem(business, binding.itemId)
  const [head, localCommits, unpushed, diffStat, dirtyFiles] = await Promise.all([
    gitHead(cwd),
    gitCommitsSince(cwd, binding.baseSha),
    gitUnpushedShas(cwd, binding.baseSha),
    gitDiffStat(cwd, binding.baseSha),
    gitDirtyFiles(cwd),
  ])
  const commits: WorkCommitView[] = localCommits.map((commit) => ({
    ...commit,
    isPushed: !unpushed.has(commit.sha),
    isLinked: isCommitLinked(commit.sha, item.linkedCommitShas),
  }))
  return { item, head, commits, diffStat, dirtyFiles }
}

async function linkCode(
  business: BusinessCommandContext,
  binding: TrackedBinding,
  commits: WorkCommitView[],
  pullRequests: string[],
): Promise<{ linked: string[]; failed: Array<{ target: string; message: string }> }> {
  const targets = [
    ...commits
      .filter((commit) => commit.isPushed && !commit.isLinked)
      .map((commit) => ({ objectType: 'commit' as const, remoteId: commit.sha, label: commit.sha.slice(0, 7) })),
    ...pullRequests.map((number) => ({
      objectType: 'change_request' as const,
      remoteId: requireText(number, '--pr 不能为空'),
      label: `PR #${number}`,
    })),
  ]
  const linked: string[] = []
  const failed: Array<{ target: string; message: string }> = []
  for (const target of targets) {
    try {
      await business.client.createCodeReference(
        binding.projectId,
        {
          targetType: 'work_item',
          targetId: binding.itemId,
          repositoryId: binding.repositoryId,
          objectType: target.objectType,
          remoteId: target.remoteId,
        },
        workWriteOptions(business),
      )
      linked.push(target.label)
    } catch (error) {
      failed.push({ target: target.label, message: error instanceof Error ? error.message : '关联失败' })
    }
  }
  return { linked, failed }
}

async function uploadLocalFiles(
  business: BusinessCommandContext,
  projectId: string,
  files: string[],
  stage: AttachmentStage,
  explicitKind?: string,
): Promise<Array<{ id: string; name: string; stage: AttachmentStage; kind: AttachmentKind }>> {
  if (files.length === 0) return []
  const blobs = await Promise.all(
    files.map(async (file) => {
      const blob = await openAsBlob(file).catch(() => {
        throw new CliError(`无法读取文件：${file}`, 2, { code: 'CONTENT_READ_FAILED' })
      })
      return { file, blob, kind: inferAttachmentKind(file, explicitKind) }
    }),
  )
  const policy = (await business.client.getAttachmentPolicy()).data
  if (blobs.length > policy.maxFilesPerSubmit) {
    throw new CliError(`单次最多上传 ${policy.maxFilesPerSubmit} 个附件`, 2, { code: 'ATTACHMENT_LIMIT_EXCEEDED' })
  }
  const oversized = blobs.find(({ blob }) => blob.size < 1 || blob.size > policy.maxFileBytes)
  if (oversized) {
    throw new CliError(`附件为空或超过服务端大小限制：${oversized.file}`, 2, { code: 'ATTACHMENT_INVALID' })
  }
  const uploaded: Array<{ id: string; name: string; stage: AttachmentStage; kind: AttachmentKind }> = []
  for (const { file, blob, kind } of blobs) {
    const name = basename(file)
    const contentType = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
    const { data } = await business.client.uploadAttachment(projectId, blob, { name, contentType, stage, kind })
    uploaded.push({ id: data.attachment.id, name, stage, kind })
  }
  return uploaded
}

function linkFailureError(failed: Array<{ target: string; message: string }>): CliError {
  const detail = failed.map((item) => `${item.target}：${item.message}`).join('；')
  return new CliError(`代码关联失败：${detail}。确认提交已推送到项目关联仓库后重试 devops work link`, 1, {
    code: 'WORK_LINK_FAILED',
  })
}

function renderStatus(data: unknown): string {
  const view = data as WorkStatusView
  if (view.binding === 'none') {
    return '当前工作区未绑定事项。运行 devops work start <#编号> 或 devops work start --new feat "标题"\n'
  }
  if (view.binding === 'untracked') return `当前工作区声明无需记录事项：${view.reason ?? ''}\n`
  const lines: string[] = []
  if (view.item) lines.push(`${view.item.ref} [${view.item.type}] ${view.item.title}（${view.item.status}）`)
  if (view.commits) {
    const pushed = view.commits.filter((commit) => commit.isPushed).length
    const linked = view.commits.filter((commit) => commit.isLinked).length
    lines.push(`提交：${view.commits.length} 个，已推送 ${pushed}，已关联 ${linked}`)
  }
  if (view.dirtyFiles && view.dirtyFiles.length > 0) {
    lines.push(`未提交改动：${view.dirtyFiles.length} 个文件`)
  }
  for (const gap of view.gaps) lines.push(`${gap.blocking ? '待完成' : '提示'}：${gap.message}`)
  return `${lines.join('\n')}\n`
}

function registerStartCommand(work: Command, context: CliContext): void {
  work
    .command('start')
    .description('绑定已有事项或一步新建并直接进入进行中（#编号、UUID、--new 或 --skip）')
    .argument('[refOrTitle]', '已有事项 #<编号>/UUID，或配合 --new 使用的新事项标题')
    .option('--new <type>', '一步新建并开工：feat/feature、bug、chore')
    .option('--body <markdown>', '配合 --new 写入简短说明')
    .option('--content-file <path>', '配合 --new 从文件或标准输入读取说明')
    .option('--project <projectId>', '项目 ID；省略时按当前 Git 远端查找')
    .option('--repository <repositoryId>', '仓库 ID；省略时按当前 Git 远端匹配')
    .option('--skip <reason>', '声明本次改动无需记录事项并说明原因')
    .option('--untracked <reason>', '--skip 的兼容别名')
    .action(async (refOrTitle: string | undefined, options: StartOptions, command: Command) => {
      const cwd = cwdOf(context)
      const startedAt = new Date().toISOString()
      const skipReason = options.skip ?? options.untracked
      if (skipReason !== undefined) {
        if (refOrTitle !== undefined || options.new !== undefined) {
          throw new CliError('--skip 不能与事项引用或 --new 同时使用', 2, { code: 'INVALID_ARGUMENTS' })
        }
        const reason = requireText(skipReason, '--skip 需要说明原因')
        await writeWorkBinding(cwd, { mode: 'untracked', reason, startedAt })
        print(context, command, { binding: 'untracked', reason })
        return
      }

      const business = await businessContext(command, context)
      const { projectId, repositoryId } = await resolveProjectRepository(context, business, options)

      let item: WorkItemSnapshot
      let created = false
      let transitioned = false

      if (options.new !== undefined) {
        const type = parseWorkItemType(options.new)
        const title = requireText(refOrTitle, '使用 --new 时请提供事项标题，例如 devops work start --new feat "标题"')
        const descriptionMarkdown = options.contentFile ? await readContent(options.contentFile, context) : options.body
        const { data } = await business.client.createWorkItem(
          projectId,
          {
            type,
            title,
            status: 'in_progress',
            ...(descriptionMarkdown ? { descriptionMarkdown } : {}),
          },
          workWriteOptions(business),
        )
        created = true
        transitioned = true
        item = {
          id: data.id,
          ref: formatWorkItemRef(data.number),
          number: data.number,
          type: data.type,
          title: data.title,
          status: data.status,
          version: data.version,
          projectId: data.projectId,
          attachmentCount: data.attachments.length,
          verificationCount: data.verifications.length,
          linkedCommitShas: [],
        }
      } else {
        const reference = parseWorkItemReference(
          requireText(refOrTitle, '缺少事项引用，例如 devops work start #12 或 devops work start --new feat "标题"'),
        )
        item = await resolveWorkItem(business, projectId, reference)
        if (CLOSED_STATUSES.has(item.status)) {
          throw new CliError(`${item.ref} 已是 ${item.status}，请先重开或恢复后再开发`, 1, { code: 'WORK_ITEM_CLOSED' })
        }
        if (item.status === 'todo') {
          await business.client.startWorkItem(item.id, { version: item.version }, workWriteOptions(business))
          item = await fetchWorkItem(business, item.id)
          transitioned = true
        }
      }

      const previous = await readWorkBinding(cwd).catch(() => null)
      const isSameItem = previous?.mode === 'tracked' && previous.itemId === item.id
      const binding: TrackedBinding = isSameItem
        ? previous
        : {
            mode: 'tracked',
            projectId,
            repositoryId,
            itemId: item.id,
            number: item.number,
            title: item.title,
            baseSha: await gitHead(cwd),
            startedAt,
            reported: null,
            submitted: null,
          }
      await writeWorkBinding(cwd, binding)
      print(context, command, {
        ref: item.ref,
        id: item.id,
        type: item.type,
        title: item.title,
        status: item.status,
        created,
        transitioned,
        projectId,
        repositoryId,
        baseSha: binding.baseSha,
      })
    })
}

function registerStatusCommand(work: Command, context: CliContext): void {
  work
    .command('status')
    .description('查看当前绑定事项、本地真实提交/未提交改动与待补记录项')
    .option('--local', '只读取本地绑定，不访问服务')
    .action(async (options: StatusOptions, command: Command) => {
      const binding = await readWorkBinding(cwdOf(context))
      if (binding === null) {
        print(context, command, { binding: 'none', gaps: [] } satisfies WorkStatusView, renderStatus)
        return
      }
      if (binding.mode === 'untracked') {
        print(
          context,
          command,
          { binding: 'untracked', reason: binding.reason, gaps: [] } satisfies WorkStatusView,
          renderStatus,
        )
        return
      }
      if (options.local) {
        const view: WorkStatusView = {
          binding: 'tracked',
          item: {
            id: binding.itemId,
            ref: formatWorkItemRef(binding.number),
            type: 'feature',
            title: binding.title,
            status: 'in_progress',
            version: 0,
            projectId: binding.projectId,
          },
          gaps: [],
        }
        print(context, command, view, renderStatus)
        return
      }
      const business = await businessContext(command, context)
      const progress = await collectWorkProgress(context, business, binding)
      const view: WorkStatusView = {
        binding: 'tracked',
        item: {
          id: progress.item.id,
          ref: progress.item.ref,
          type: progress.item.type,
          title: progress.item.title,
          status: progress.item.status,
          version: progress.item.version,
          projectId: progress.item.projectId,
        },
        attachmentCount: progress.item.attachmentCount,
        verificationCount: progress.item.verificationCount,
        commits: progress.commits,
        dirtyFiles: progress.dirtyFiles,
        gaps: computeWorkGaps({ binding, ...progress }),
      }
      print(context, command, view, renderStatus)
    })
}

function registerAttachCommand(work: Command, context: CliContext): void {
  work
    .command('attach')
    .description('上传设计稿、截图或报告并增量绑定到当前事项')
    .argument('<files...>', '本地文件路径')
    .option('--stage <stage>', `所属阶段：${ATTACHMENT_STAGES.join('、')}`, 'context')
    .option('--kind <kind>', `文件分类：${ATTACHMENT_KINDS.join('、')}（默认按扩展名推断）`)
    .option('--note <text>', '同时追加一条评论说明这些附件')
    .action(async (files: string[], options: AttachOptions, command: Command) => {
      const stage = ATTACHMENT_STAGES.find((item) => item === options.stage)
      if (!stage) {
        throw new CliError(`--stage 可选值：${ATTACHMENT_STAGES.join('、')}`, 2, { code: 'INVALID_ARGUMENTS' })
      }
      const binding = await requireTrackedBinding(cwdOf(context))
      const business = await businessContext(command, context)
      const item = await fetchWorkItem(business, binding.itemId)
      const uploaded = await uploadLocalFiles(business, binding.projectId, files, stage, options.kind)
      await business.client.updateWorkItem(
        item.id,
        {
          version: item.version,
          addAttachmentIds: uploaded.map((file) => file.id),
          addAttachmentStage: stage,
        },
        workWriteOptions(business),
      )
      if (options.note?.trim()) {
        const list = uploaded.map((file) => `- ${file.name}`).join('\n')
        await business.client.addWorkItemComment(
          item.id,
          { bodyMarkdown: `${options.note.trim()}\n\n${list}` },
          workWriteOptions(business),
        )
      }
      print(context, command, { ref: item.ref, attachments: uploaded })
    })
}

function registerLogCommand(work: Command, context: CliContext): void {
  work
    .command('log')
    .description('在当前事项记录中途进展或方案决策，并自动附带真实改动统计')
    .argument('[text...]', '记录正文；较长内容使用 --content-file')
    .option('--content-file <path>', 'Markdown 文件；- 表示标准输入')
    .action(async (words: string[], options: LogOptions, command: Command) => {
      const text = options.contentFile ? await readContent(options.contentFile, context) : words.join(' ')
      const body = requireText(text, '记录内容不能为空')
      const cwd = cwdOf(context)
      const binding = await requireTrackedBinding(cwd)
      const business = await businessContext(command, context)
      const [head, diffStat] = await Promise.all([gitHead(cwd), gitDiffStat(cwd, binding.baseSha)])
      const bodyMarkdown = diffStat ? `${body}\n\n> 改动统计：\`${diffStat}\`` : body
      await business.client.addWorkItemComment(binding.itemId, { bodyMarkdown }, workWriteOptions(business))
      await writeWorkBinding(cwd, { ...binding, reported: { head, at: new Date().toISOString() } })
      print(context, command, { ref: formatWorkItemRef(binding.number), commented: true, diffStat })
    })
}

function registerLinkCommand(work: Command, context: CliContext): void {
  work
    .command('link')
    .description('把已推送且未关联的提交及指定 PR 关联到当前事项')
    .option('--pr <number>', 'PR 编号，可重复', collectValues, [])
    .action(async (options: LinkOptions, command: Command) => {
      const binding = await requireTrackedBinding(cwdOf(context))
      const business = await businessContext(command, context)
      const progress = await collectWorkProgress(context, business, binding)
      const result = await linkCode(business, binding, progress.commits, options.pr)
      if (result.failed.length > 0) throw linkFailureError(result.failed)
      const localOnly = progress.commits.filter((commit) => !commit.isPushed).map((commit) => commit.sha.slice(0, 7))
      print(context, command, { ref: progress.item.ref, linked: result.linked, localOnly })
    })
}

function registerSubmitCommand(work: Command, context: CliContext): void {
  work
    .command('submit')
    .description('一步采集真实 Git 提交/diff 统计、关联代码、上传测试截图并提交验收')
    .option('--summary <text>', '改动与验证摘要（必填）')
    .option('--check <entry>', '检查项：<名称>:<passed|failed|skipped>[:说明]，可重复', collectValues, [])
    .option('--attach <path>', '测试截图/录屏/报告文件路径，可重复', collectValues, [])
    .option('--pr <number>', '同时关联的 PR 编号，可重复', collectValues, [])
    .option('--draft', '仅沉淀真实记录与截图，不流转至待验收')
    .action(async (options: SubmitOptions, command: Command) => {
      const summary = requireText(options.summary, '缺少 --summary 改动与验证摘要')
      const checks = parseCheckArguments(options.check)
      const cwd = cwdOf(context)
      const binding = await requireTrackedBinding(cwd)
      const business = await businessContext(command, context)
      const progress = await collectWorkProgress(context, business, binding)
      const link = await linkCode(business, binding, progress.commits, options.pr)
      if (link.failed.length > 0) throw linkFailureError(link.failed)
      const uploaded = await uploadLocalFiles(business, binding.projectId, options.attach, 'verification')
      // 代码关联后重读事项版本，避免版本号过期。
      const latest = await fetchWorkItem(business, binding.itemId)
      const { data } = await business.client.submitWorkItemVerification(
        latest.id,
        {
          version: latest.version,
          summary,
          commits: progress.commits.map((commit) => ({
            sha: commit.sha,
            subject: commit.subject,
            pushed: commit.isPushed,
          })),
          ...(progress.diffStat ? { diffStat: progress.diffStat } : {}),
          ...(checks.length > 0 ? { checks } : {}),
          ...(uploaded.length > 0 ? { attachmentIds: uploaded.map((file) => file.id) } : {}),
          ...(options.draft ? { draft: true } : {}),
        },
        workWriteOptions(business),
      )
      const checkpoint = { head: progress.head, at: new Date().toISOString() }
      await writeWorkBinding(cwd, { ...binding, reported: checkpoint, submitted: checkpoint })
      print(context, command, {
        ref: latest.ref,
        status: data.item.status,
        round: data.verification.round,
        linked: link.linked,
        localOnly: progress.commits.filter((commit) => !commit.isPushed).map((commit) => commit.sha.slice(0, 7)),
        diffStat: progress.diffStat,
        attachments: uploaded.map((file) => file.name),
      })
    })
}

/**
 * 注册 `devops work`：将当前 Git worktree 绑定到统一事项，提供一键建单开工、真实代码采集、截图上传与提交验收。
 * @param program CLI 根命令。
 * @param context CLI 输入输出上下文。
 */
export function registerWorkCommands(program: Command, context: CliContext): void {
  const work = program.command('work').description('绑定当前工作区事项，自动采集真实改动、上传测试截图并提交验收')
  registerStartCommand(work, context)
  registerStatusCommand(work, context)
  registerAttachCommand(work, context)
  registerLogCommand(work, context)
  registerLinkCommand(work, context)
  registerSubmitCommand(work, context)
  work
    .command('stop')
    .description('解除当前工作区的事项绑定')
    .action(async (_options: unknown, command: Command) => {
      const cwd = cwdOf(context)
      const previous = await readWorkBinding(cwd).catch(() => null)
      await clearWorkBinding(cwd)
      const ref = previous?.mode === 'tracked' ? formatWorkItemRef(previous.number) : null
      print(context, command, { cleared: true, ref })
    })
}
