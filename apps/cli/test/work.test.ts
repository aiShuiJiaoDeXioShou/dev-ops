import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Command, CommanderError } from 'commander'

import { registerWorkCommands } from '../src/commands/work.ts'
import type { CliContext } from '../src/lib/context.ts'
import { reportError } from '../src/lib/errors.ts'
import { normalizeRepositoryUrl } from '../src/lib/git.ts'
import { computeWorkGaps, type WorkItemSnapshot } from '../src/lib/work-item.ts'
import type { TrackedBinding } from '../src/lib/work-binding.ts'
import { failureEnvelope, startStubServer, successEnvelope } from './support/stub-server.ts'

const TEAM_ID = '10000000-0000-4000-8000-000000000001'
const PROJECT_ID = '20000000-0000-4000-8000-000000000002'
const REPOSITORY_ID = '30000000-0000-4000-8000-000000000003'
const ITEM_ID = '40000000-0000-4000-8000-000000000004'
const ATTACHMENT_ID = '60000000-0000-4000-8000-000000000006'
const REMOTE_URL = 'https://github.com/acme/demo.git'

interface RecordedRequest {
  method: string
  path: string
  headers: IncomingMessage['headers']
  body: unknown
}

interface WorkItemState {
  type: 'feature' | 'bug' | 'chore'
  status: 'todo' | 'in_progress' | 'in_review' | 'done' | 'cancelled'
  version: number
  title: string
  linkedCodeReferences: Array<{ objectType: string; remoteId: string }>
  attachments: Array<{ id: string }>
  verifications: Array<{ round: number }>
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/** 创建带远端跟踪分支的临时仓库。 */
async function createRepository(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'devops-work-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bare = join(root, 'remote.git')
  const cwd = join(root, 'work')
  git(root, ['init', '--bare', '-b', 'main', bare])
  git(root, ['init', '-b', 'main', cwd])
  git(cwd, ['config', 'user.email', 'dev@example.com'])
  git(cwd, ['config', 'user.name', 'Dev'])
  git(cwd, ['remote', 'add', 'origin', REMOTE_URL])
  git(cwd, ['config', 'remote.origin.pushurl', bare])
  await commitFile(cwd, 'README.md', 'init')
  git(cwd, ['push', '-q', 'origin', 'main'])
  git(cwd, ['fetch', '-q', bare, 'main:refs/remotes/origin/main'])
  return cwd
}

async function commitFile(cwd: string, file: string, content: string): Promise<string> {
  await writeFile(join(cwd, file), content)
  git(cwd, ['add', file])
  git(cwd, ['commit', '-q', '-m', `改动 ${file}`])
  return git(cwd, ['rev-parse', 'HEAD'])
}

function pushToOrigin(cwd: string): void {
  git(cwd, ['push', '-q', 'origin', 'main'])
  git(cwd, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  const raw = Buffer.concat(chunks)
  if (raw.length === 0) return undefined
  const contentType = String(request.headers['content-type'] ?? '')
  if (contentType.includes('application/octet-stream')) return raw
  return JSON.parse(raw.toString('utf8'))
}

/** 模拟 `devops work` 依赖的统一事项平台接口并记录所有请求。 */
async function startPlatform(t: TestContext, state: WorkItemState) {
  const requests: RecordedRequest[] = []
  const detail = () => ({
    id: ITEM_ID,
    projectId: PROJECT_ID,
    number: 12,
    type: state.type,
    title: state.title,
    status: state.status,
    version: state.version,
    attachments: state.attachments,
    verifications: state.verifications,
    linkedCodeReferences: state.linkedCodeReferences,
  })
  const routes: Record<string, (body: unknown, headers: IncomingMessage['headers']) => unknown> = {
    'GET /api/v1/me': () => ({ user: { id: '50000000-0000-4000-8000-000000000005' }, teams: [{ id: TEAM_ID }] }),
    [`GET /api/v1/teams/${TEAM_ID}/projects`]: () => ({
      items: [{ id: PROJECT_ID }],
      page: 1,
      pageSize: 100,
      total: 1,
    }),
    [`GET /api/v1/projects/${PROJECT_ID}/repositories`]: () => [
      { id: REPOSITORY_ID, webUrl: 'https://github.com/acme/demo' },
    ],
    [`GET /api/v1/projects/${PROJECT_ID}/work-items`]: () => ({
      items: [{ id: ITEM_ID, number: 12 }],
      page: 1,
      pageSize: 100,
      total: 1,
    }),
    [`POST /api/v1/projects/${PROJECT_ID}/work-items`]: (body) => {
      const payload = body as { type?: WorkItemState['type']; title?: string; status?: WorkItemState['status'] }
      state.type = payload.type ?? 'feature'
      state.title = payload.title ?? state.title
      state.status = payload.status ?? 'todo'
      return detail()
    },
    [`GET /api/v1/work-items/${ITEM_ID}`]: detail,
    [`POST /api/v1/work-items/${ITEM_ID}/start`]: () => {
      state.status = 'in_progress'
      state.version += 1
      return detail()
    },
    [`POST /api/v1/work-items/${ITEM_ID}/update`]: () => {
      state.version += 1
      return detail()
    },
    [`POST /api/v1/work-items/${ITEM_ID}/comments`]: () => ({ id: 'comment-1' }),
    'GET /api/v1/attachments/policy': () => ({
      maxFileBytes: 10_000_000,
      maxFilesPerSubmit: 10,
      maxFilesPerRecord: 50,
      tempRetentionHours: 24,
    }),
    [`POST /api/v1/projects/${PROJECT_ID}/attachments`]: (_body, headers) => ({
      attachment: {
        id: ATTACHMENT_ID,
        fileName: decodeURIComponent(String(headers['x-file-name'] ?? 'shot.png')),
        sizeBytes: 4,
        contentType: String(headers['x-file-type'] ?? 'image/png'),
        sha256: 'a'.repeat(64),
        stage: String(headers['x-attachment-stage'] ?? 'context'),
        kind: String(headers['x-attachment-kind'] ?? 'screenshot'),
        status: 'temp',
        uploadedAt: '2026-11-26T00:00:00.000Z',
      },
    }),
    [`POST /api/v1/projects/${PROJECT_ID}/code-references`]: (body) => {
      if (typeof body === 'object' && body !== null && 'remoteId' in body && typeof body.remoteId === 'string') {
        state.linkedCodeReferences.push({ objectType: 'commit', remoteId: body.remoteId })
      }
      return { id: 'reference' }
    },
    [`POST /api/v1/work-items/${ITEM_ID}/submit`]: (body) => {
      const payload = body as { draft?: boolean }
      if (!payload.draft) state.status = 'in_review'
      state.version += 1
      const round = state.verifications.length + 1
      state.verifications.push({ round })
      return { item: detail(), verification: { id: 'ver-1', round }, activityId: 'activity-1' }
    },
  }
  const baseUrl = await startStubServer(t, async (incoming, response) => {
    const body = await readBody(incoming)
    const path = new URL(incoming.url ?? '/', 'http://stub.local').pathname
    const method = incoming.method ?? ''
    requests.push({ method, path, headers: incoming.headers, body })
    response.setHeader('content-type', 'application/json')
    const route = routes[`${method} ${path}`]
    response.end(route ? successEnvelope(route(body, incoming.headers)) : failureEnvelope('NOT_FOUND', '资源不存在'))
  })
  return { baseUrl, requests }
}

async function execute(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  let stdout = ''
  let stderr = ''
  const context: CliContext = {
    version: '1.0.0',
    env,
    cwd,
    stdout: (message) => {
      stdout += message
    },
    stderr: (message) => {
      stderr += message
    },
    readStdin: async () => '',
  }
  const program = new Command()
    .option('--server <url>')
    .option('--timeout <ms>')
    .option('--json')
    .option('--team <teamId>')
    .option('--idempotency-key <uuid>')
    .exitOverride()
    .configureOutput({ writeOut: (message) => context.stdout(message), writeErr: () => undefined })
  registerWorkCommands(program, context)
  try {
    await program.parseAsync(args, { from: 'user' })
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (error instanceof CommanderError) return { code: 2, stdout, stderr }
    return { code: reportError(error, { json: args.includes('--json'), stderr: context.stderr }), stdout, stderr }
  }
}

function envFor(baseUrl: string): NodeJS.ProcessEnv {
  return { DEV_OPS_SERVER: baseUrl, DEV_OPS_TOKEN: 'devops_pat_work_test_token' }
}

function freshState(overrides: Partial<WorkItemState> = {}): WorkItemState {
  return {
    type: 'feature',
    status: 'todo',
    version: 1,
    title: '登录页改版',
    linkedCodeReferences: [],
    attachments: [],
    verifications: [],
    ...overrides,
  }
}

function parseData(stdout: string): Record<string, unknown> {
  const envelope: unknown = JSON.parse(stdout)
  assert.ok(typeof envelope === 'object' && envelope !== null && 'data' in envelope)
  const { data } = envelope
  assert.ok(typeof data === 'object' && data !== null)
  return { ...data }
}

test('work start 按 Git 远端找到项目，把待办事项流转为进行中并写入私有绑定', async (t) => {
  const cwd = await createRepository(t)
  const state = freshState()
  const { baseUrl, requests } = await startPlatform(t, state)

  const result = await execute(cwd, ['work', 'start', '#12', '--json'], envFor(baseUrl))

  assert.equal(result.code, 0, result.stderr)
  const data = parseData(result.stdout)
  assert.equal(data.ref, '#12')
  assert.equal(data.transitioned, true)
  assert.equal(data.status, 'in_progress')
  assert.ok(requests.some((request) => request.path.endsWith('/start')))
  const bindingPath = join(cwd, git(cwd, ['rev-parse', '--git-path', 'devops/active.json']))
  const binding: unknown = JSON.parse(await readFile(bindingPath, 'utf8'))
  assert.ok(typeof binding === 'object' && binding !== null && 'repositoryId' in binding)
  assert.equal(binding.repositoryId, REPOSITORY_ID)
  assert.equal(git(cwd, ['status', '--porcelain']), '', '绑定文件不应出现在工作区改动中')
})

test('work start --new 一步创建事项并直接进入进行中', async (t) => {
  const cwd = await createRepository(t)
  const state = freshState()
  const { baseUrl, requests } = await startPlatform(t, state)

  const result = await execute(cwd, ['work', 'start', '--new', 'bug', '修复登录抖动', '--json'], envFor(baseUrl))

  assert.equal(result.code, 0, result.stderr)
  const data = parseData(result.stdout)
  assert.equal(data.created, true)
  assert.equal(data.type, 'bug')
  assert.equal(data.status, 'in_progress')
  const createRequest = requests.find((request) => request.method === 'POST' && request.path.endsWith('/work-items'))
  assert.deepEqual(createRequest?.body, {
    type: 'bug',
    title: '修复登录抖动',
    status: 'in_progress',
  })
})

test('work start 拒绝格式错误的事项引用并以参数错误退出', async (t) => {
  const cwd = await createRepository(t)
  const state = freshState()
  const { baseUrl } = await startPlatform(t, state)
  const result = await execute(cwd, ['work', 'start', 'TASK-1'], envFor(baseUrl))
  assert.equal(result.code, 2)
  assert.match(result.stderr, /#<编号>/)
})

test('work start --skip 记录无需事项的原因，status 原样返回', async (t) => {
  const cwd = await createRepository(t)
  assert.equal((await execute(cwd, ['work', 'start', '--skip', '只回答咨询'])).code, 0)
  const status = await execute(cwd, ['work', 'status', '--json'])
  assert.equal(status.code, 0, status.stderr)
  assert.deepEqual(parseData(status.stdout), { binding: 'untracked', reason: '只回答咨询', gaps: [] })
})

test('work status 未绑定时不访问服务并返回 none', async (t) => {
  const cwd = await createRepository(t)
  const result = await execute(cwd, ['work', 'status', '--json'], envFor('http://127.0.0.1:9'))
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(parseData(result.stdout), { binding: 'none', gaps: [] })
})

test('work submit 采集真实提交、上传验证截图并流转至待验收', async (t) => {
  const cwd = await createRepository(t)
  const state = freshState({ status: 'in_progress' })
  const { baseUrl, requests } = await startPlatform(t, state)
  assert.equal((await execute(cwd, ['work', 'start', '12'], envFor(baseUrl))).code, 0)
  const sha = await commitFile(cwd, 'login.ts', 'export const ok = true\n')
  pushToOrigin(cwd)

  const shotPath = join(cwd, 'desktop-1440.png')
  await writeFile(shotPath, Buffer.from([137, 80, 78, 71]))

  const before = parseData((await execute(cwd, ['work', 'status', '--json'], envFor(baseUrl))).stdout)
  const blocking = (before.gaps as Array<{ code: string; blocking: boolean }>).filter((gap) => gap.blocking)
  assert.deepEqual(
    blocking.map((gap) => gap.code),
    ['UNLINKED_COMMITS', 'UNREPORTED_COMMITS'],
  )

  const submitted = await execute(
    cwd,
    ['work', 'submit', '--summary', '完成登录页改造', '--check', 'pnpm check:passed', '--attach', shotPath, '--json'],
    envFor(baseUrl),
  )
  assert.equal(submitted.code, 0, submitted.stderr)
  const data = parseData(submitted.stdout)
  assert.equal(data.status, 'in_review')
  assert.equal(data.round, 1)

  const reference = requests.find((request) => request.path.endsWith('/code-references'))
  assert.deepEqual(reference?.body, {
    targetType: 'work_item',
    targetId: ITEM_ID,
    repositoryId: REPOSITORY_ID,
    objectType: 'commit',
    remoteId: sha,
  })
  const upload = requests.find((request) => request.path.endsWith('/attachments'))
  assert.equal(upload?.headers['x-attachment-stage'], 'verification')
  assert.equal(upload?.headers['x-attachment-kind'], 'screenshot')

  const submitReq = requests.find((request) => request.path.endsWith('/submit'))
  assert.deepEqual(submitReq?.body, {
    version: 1,
    summary: '完成登录页改造',
    commits: [{ sha, subject: '改动 login.ts', pushed: true }],
    diffStat: '1 file changed, 1 insertion(+)',
    checks: [{ name: 'pnpm check', status: 'passed' }],
    attachmentIds: [ATTACHMENT_ID],
  })

  const after = parseData((await execute(cwd, ['work', 'status', '--json'], envFor(baseUrl))).stdout)
  assert.deepEqual(
    (after.gaps as Array<{ blocking: boolean }>).filter((gap) => gap.blocking),
    [],
  )
})

test('work 命令在服务不可达时以退出码 1 失败', async (t) => {
  const cwd = await createRepository(t)
  const result = await execute(cwd, ['work', 'start', '#12', '--timeout', '500'], envFor('http://127.0.0.1:9'))
  assert.equal(result.code, 1)
  assert.equal(result.stdout, '')
})

test('computeWorkGaps 只在 HEAD 超过最近回写点时阻断，工作区未提交改动仅作非阻断提醒', () => {
  const binding: TrackedBinding = {
    mode: 'tracked',
    projectId: PROJECT_ID,
    repositoryId: REPOSITORY_ID,
    itemId: ITEM_ID,
    number: 12,
    title: '登录页改版',
    baseSha: 'base',
    startedAt: '2026-11-26T00:00:00.000Z',
    reported: { head: 'head-1', at: '2026-11-26T01:00:00.000Z' },
    submitted: null,
  }
  const item: WorkItemSnapshot = {
    id: ITEM_ID,
    ref: '#12',
    number: 12,
    type: 'feature',
    title: '登录页改版',
    status: 'in_progress',
    version: 3,
    projectId: PROJECT_ID,
    attachmentCount: 0,
    verificationCount: 0,
    linkedCommitShas: [],
  }
  const commits = [{ sha: 'head-1', subject: '改动', isPushed: false, isLinked: false }]
  const gaps = (head: string, dirtyFiles: string[] = []) =>
    computeWorkGaps({ binding, item, commits, head, dirtyFiles })

  assert.deepEqual(
    gaps('head-1').map((gap) => gap.code),
    [],
  )
  assert.deepEqual(
    gaps('head-2').map((gap) => gap.code),
    ['UNREPORTED_COMMITS'],
  )
  const dirty = gaps('head-1', ['apps/web/src/main.tsx'])
  assert.deepEqual(
    dirty.map((gap) => ({ code: gap.code, blocking: gap.blocking })),
    [{ code: 'DIRTY_WORKTREE', blocking: false }],
  )
})

test('normalizeRepositoryUrl 统一 HTTPS、SSH 与 scp 形式', () => {
  const expected = 'github.com/acme/demo'
  assert.equal(normalizeRepositoryUrl('https://github.com/acme/demo'), expected)
  assert.equal(normalizeRepositoryUrl('https://token@github.com/Acme/demo.git'), expected)
  assert.equal(normalizeRepositoryUrl('git@github.com:acme/demo.git'), expected)
  assert.equal(normalizeRepositoryUrl('ssh://git@github.com:22/acme/demo.git'), expected)
})
