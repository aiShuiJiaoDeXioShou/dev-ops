import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { runCli } from '../src/cli.ts'
import { startStubServer, successEnvelope } from './support/stub-server.ts'

const teamId = randomUUID()
const personalToken = 'devops_pat_chat_fixture'

async function execute(server: string, args: string[], stdinText = '') {
  let stdout = ''
  let stderr = ''
  const code = await runCli([...args, '--json'], {
    version: '0.0.0-test',
    env: { DEV_OPS_SERVER: server, DEV_OPS_TOKEN: personalToken, DEV_OPS_TEAM: teamId },
    stdout: (chunk) => {
      stdout += chunk
    },
    stderr: (chunk) => {
      stderr += chunk
    },
    readStdin: async () => stdinText,
  })
  return { code, stdout, stderr }
}

test('chat dm / new-context / rows 与审批决策命令走正确的接口路径与契约', async (t) => {
  const botId = randomUUID()
  const chatId = randomUUID()
  const approvalId = randomUUID()
  const seen: string[] = []

  const server = await startStubServer(t, (req, res) => {
    seen.push(`${req.method} ${req.url}`)
    res.setHeader('content-type', 'application/json')
    if (req.url === `/api/v1/teams/${teamId}/bot-chats/dm`) {
      res.end(successEnvelope({ id: chatId, kind: 'dm', generation: 1 }))
      return
    }
    if (req.url === `/api/v1/bot-chats/${chatId}/new-context`) {
      res.end(successEnvelope({ chatId, generation: 2, dividerRow: { id: randomUUID(), kind: 'divider' } }))
      return
    }
    if (req.url?.startsWith(`/api/v1/bot-chats/${chatId}/rows`)) {
      res.end(successEnvelope({ items: [], hasMore: false, latestUpdatedSeq: 5 }))
      return
    }
    if (req.url === `/api/v1/bot-approvals/${approvalId}/decide`) {
      res.end(successEnvelope({ id: approvalId, status: 'approved' }))
      return
    }
    res.end(successEnvelope({}))
  })

  const dm = await execute(server, ['chat', 'dm', '--file', '-'], JSON.stringify({ botId }))
  assert.equal(dm.code, 0, dm.stderr)

  const newCtx = await execute(server, ['chat', 'new-context', chatId])
  assert.equal(newCtx.code, 0, newCtx.stderr)
  assert.equal(JSON.parse(newCtx.stdout).data.generation, 2)

  const rows = await execute(server, ['chat', 'rows', chatId, '--after-updated-seq', '2'])
  assert.equal(rows.code, 0, rows.stderr)

  const decide = await execute(
    server,
    ['chat', 'approval', 'decide', approvalId, '--file', '-'],
    JSON.stringify({ decision: 'approve' }),
  )
  assert.equal(decide.code, 0, decide.stderr)

  assert.deepEqual(seen, [
    `POST /api/v1/teams/${teamId}/bot-chats/dm`,
    `POST /api/v1/bot-chats/${chatId}/new-context`,
    `GET /api/v1/bot-chats/${chatId}/rows?afterUpdatedSeq=2`,
    `POST /api/v1/bot-approvals/${approvalId}/decide`,
  ])
})

test('bot remove 与 chat remove 在非交互环境下必须传 --yes 确认', async (t) => {
  const botId = randomUUID()
  const chatId = randomUUID()
  let calls = 0
  const server = await startStubServer(t, (_req, res) => {
    calls += 1
    res.setHeader('content-type', 'application/json')
    res.end(successEnvelope({ removed: true }))
  })

  const blockedBot = await execute(
    server,
    ['bot', 'remove', botId, '--file', '-'],
    JSON.stringify({ configVersion: 1 }),
  )
  assert.equal(blockedBot.code, 2)
  assert.equal(calls, 0)

  const blockedChat = await execute(server, ['chat', 'remove', chatId])
  assert.equal(blockedChat.code, 2)
  assert.equal(calls, 0)

  const confirmedBot = await execute(
    server,
    ['bot', 'remove', botId, '--file', '-', '--yes'],
    JSON.stringify({ configVersion: 1 }),
  )
  assert.equal(confirmedBot.code, 0, confirmedBot.stderr)

  const confirmedChat = await execute(server, ['chat', 'remove', chatId, '--yes'])
  assert.equal(confirmedChat.code, 0, confirmedChat.stderr)
  assert.equal(calls, 2)
})
