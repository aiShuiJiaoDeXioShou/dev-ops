import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Command, CommanderError } from 'commander'
import { registerItemCommands } from '../src/commands/item.ts'
import type { CliContext } from '../src/lib/context.ts'
import { reportError } from '../src/lib/errors.ts'
import { failureEnvelope, startStubServer, successEnvelope } from './support/stub-server.ts'

const TOKEN = 'devops_pat_item_test_token_1234567890'
const PROJECT_ID = '20000000-0000-4000-8000-000000000002'
const ITEM_ID = '40000000-0000-4000-8000-000000000004'
const TARGET_ID = '40000000-0000-4000-8000-000000000009'

interface Recorded {
  method: string
  path: string
  body: string
}

async function startStub(t: TestContext, handler: (req: Recorded) => string) {
  const requests: Recorded[] = []
  const server = await startStubServer(t, (request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => {
      const captured = { method: request.method ?? '', path: request.url ?? '', body }
      requests.push(captured)
      response.setHeader('content-type', 'application/json')
      response.end(handler(captured))
    })
  })
  return { server, requests }
}

async function execute(args: string[], server: string) {
  let stdout = ''
  let stderr = ''
  const context: CliContext = {
    version: '1.0.0',
    env: { DEV_OPS_TOKEN: TOKEN, DEV_OPS_SERVER: server },
    stdout: (message) => {
      stdout += message
    },
    stderr: (message) => {
      stderr += message
    },
    readStdin: async () => '',
  }
  const program = new Command()
    .name('devops')
    .option('--server <url>')
    .option('--timeout <ms>')
    .option('--json')
    .option('--team <teamId>')
    .option('--idempotency-key <uuid>')
    .option('--page <n>')
    .option('--page-size <n>')
    .option('--all')
    .exitOverride()
    .configureOutput({ writeOut: (m) => context.stdout(m), writeErr: () => undefined })
  registerItemCommands(program, context)
  try {
    await program.parseAsync(args, { from: 'user' })
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (error instanceof CommanderError) return { code: 2, stdout, stderr }
    return { code: reportError(error, { json: args.includes('--json'), stderr: context.stderr }), stdout, stderr }
  }
}

test('item create / submit / review 发送正确契约字段并解析 --type feat 与 --check', async (t) => {
  const detail = {
    id: ITEM_ID,
    projectId: PROJECT_ID,
    number: 1,
    type: 'feature',
    title: '统一事项',
    status: 'in_progress',
    version: 2,
  }
  const { server, requests } = await startStub(t, (req) => {
    const path = new URL(req.path, 'http://127.0.0.1').pathname
    if (req.method === 'POST' && path === `/api/v1/projects/${PROJECT_ID}/work-items`) return successEnvelope(detail)
    if (req.method === 'GET' && path === `/api/v1/work-items/${ITEM_ID}`) return successEnvelope(detail)
    if (req.method === 'POST' && path === `/api/v1/work-items/${ITEM_ID}/submit`) {
      return successEnvelope({
        item: { ...detail, status: 'in_review', version: 3 },
        verification: { round: 1 },
        activityId: 'a1',
      })
    }
    if (req.method === 'POST' && path === `/api/v1/work-items/${ITEM_ID}/review`) {
      return successEnvelope({ ...detail, status: 'done', version: 4 })
    }
    if (req.method === 'POST' && path === `/api/v1/work-items/${ITEM_ID}/links`) return successEnvelope(detail)
    if (req.method === 'POST' && path === `/api/v1/work-items/${ITEM_ID}/links/${TARGET_ID}/remove`) {
      return successEnvelope(detail)
    }
    return failureEnvelope('NOT_FOUND', `unexpected ${req.method} ${path}`)
  })

  const created = await execute(
    ['item', 'create', '--project', PROJECT_ID, '--type', 'feat', '--title', '统一事项', '--start', '--json'],
    server,
  )
  assert.equal(created.code, 0, created.stderr)
  assert.deepEqual(JSON.parse(requests[0]?.body ?? '{}'), {
    type: 'feature',
    title: '统一事项',
    status: 'in_progress',
  })

  const submitted = await execute(
    [
      'item',
      'submit',
      ITEM_ID,
      '--summary',
      '已完成自测',
      '--check',
      'pnpm check:passed:全部通过',
      '--expected-version',
      '2',
      '--json',
    ],
    server,
  )
  assert.equal(submitted.code, 0, submitted.stderr)
  assert.deepEqual(JSON.parse(requests[1]?.body ?? '{}'), {
    version: 2,
    summary: '已完成自测',
    checks: [{ name: 'pnpm check', status: 'passed', note: '全部通过' }],
  })

  const reviewed = await execute(
    ['item', 'review', ITEM_ID, '--decision', 'approve', '--expected-version', '3', '--json'],
    server,
  )
  assert.equal(reviewed.code, 0, reviewed.stderr)
  assert.deepEqual(JSON.parse(requests[2]?.body ?? '{}'), { version: 3, decision: 'approve' })

  const linked = await execute(
    ['item', 'link', ITEM_ID, '--target', TARGET_ID, '--expected-version', '4', '--json'],
    server,
  )
  assert.equal(linked.code, 0, linked.stderr)
  assert.deepEqual(JSON.parse(requests[3]?.body ?? '{}'), { version: 4, targetItemId: TARGET_ID })

  const unlinked = await execute(
    ['item', 'unlink', ITEM_ID, '--target', TARGET_ID, '--expected-version', '4', '--json'],
    server,
  )
  assert.equal(unlinked.code, 0, unlinked.stderr)
  assert.deepEqual(JSON.parse(requests[4]?.body ?? '{}'), { version: 4 })
})

test('item 拒绝非法 --type、--check 和 --decision 并以退出码 2 返回', async (t) => {
  const { server, requests } = await startStub(t, () => successEnvelope({}))
  const badType = await execute(['item', 'create', '--project', PROJECT_ID, '--type', 'epic', '--title', 'x'], server)
  assert.equal(badType.code, 2)
  const badCheck = await execute(
    ['item', 'submit', ITEM_ID, '--summary', 'x', '--check', 'invalid', '--expected-version', '1'],
    server,
  )
  assert.equal(badCheck.code, 2)
  const badDecision = await execute(
    ['item', 'review', ITEM_ID, '--decision', 'maybe', '--expected-version', '1'],
    server,
  )
  assert.equal(badDecision.code, 2)
  assert.equal(requests.length, 0)
})
