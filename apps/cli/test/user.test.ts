import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import { test } from 'node:test'
import { runCli } from '../src/cli.ts'
import { failureEnvelope, startStubServer, successEnvelope } from './support/stub-server.ts'

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const TOKEN = 'devops_pat_abcdefghijklmnopqrstuvwxyz012345'

async function execute(args: string[], env: NodeJS.ProcessEnv = {}, stdin = '') {
  let stdout = ''
  let stderr = ''
  const code = await runCli(args, {
    version: '1.2.3',
    env,
    stdout: (message) => {
      stdout += message
    },
    stderr: (message) => {
      stderr += message
    },
    readStdin: async () => stdin,
  })
  return { code, stdout, stderr }
}

test('user reset-password 帮助可离线查看且校验必填参数、确认与 stdin 冲突', async () => {
  const help = await execute(['user', 'reset-password', '--help'])
  assert.equal(help.code, 0)
  assert.match(help.stdout, /--email/)
  assert.match(help.stdout, /--password-stdin/)
  assert.equal(help.stderr, '')

  const missingEmail = await execute(['user', 'reset-password', '--yes'])
  assert.equal(missingEmail.code, 2)
  assert.match(missingEmail.stderr, /--email/)

  const missingConfirm = await execute(['user', 'reset-password', '--email', 'u@example.test', '--password-stdin'])
  assert.equal(missingConfirm.code, 2)
  assert.match(missingConfirm.stderr, /--yes/)

  const stdinConflict = await execute(
    ['user', 'reset-password', '--email', 'u@example.test', '--password-stdin', '--token-stdin', '--yes'],
    {},
    'NewPassword123',
  )
  assert.equal(stdinConflict.code, 2)
  assert.match(stdinConflict.stderr, /标准输入/)

  const missingPassword = await execute(['user', 'reset-password', '--email', 'u@example.test', '--yes'])
  assert.equal(missingPassword.code, 2)
  assert.match(missingPassword.stderr, /DEV_OPS_RESET_PASSWORD|--password-stdin/)

  const secret = 'SuperSecretPass123!'
  const cliArgRejected = await execute(['user', 'reset-password', '--email', 'u@example.test', '--password', secret])
  assert.equal(cliArgRejected.code, 2)
  assert.equal(cliArgRejected.stdout.includes(secret), false)
  assert.equal(cliArgRejected.stderr.includes(secret), false)

  const shortSecret = 'Tiny1!'
  const tooShort = await execute(
    ['user', 'reset-password', '--email', 'u@example.test', '--password-stdin', '--yes'],
    {},
    shortSecret,
  )
  assert.equal(tooShort.code, 2)
  assert.equal(tooShort.stderr.includes(shortSecret), false)
  assert.match(tooShort.stderr, /8-128/)
})

test('user reset-password 通过 --password-stdin 与环境变量调用平台重置接口且不泄露密码', async (t) => {
  const received: Array<{ method?: string; url?: string; body: unknown }> = []
  const server = await startStubServer(t, async (request, response) => {
    received.push({ method: request.method, url: request.url, body: await readJsonBody(request) })
    response.end(
      successEnvelope({
        userId: '11111111-1111-4111-8111-111111111111',
        email: 'member@example.test',
        name: '成员甲',
        revokedSessionCount: 3,
      }),
    )
  })

  const secretStdin = 'ResetViaStdin2026!'
  const viaStdin = await execute(
    ['user', 'reset-password', '--email', 'member@example.test', '--password-stdin', '--yes', '--json'],
    { DEV_OPS_SERVER: server, DEV_OPS_TOKEN: TOKEN },
    `${secretStdin}\n`,
  )
  assert.equal(viaStdin.code, 0, viaStdin.stderr)
  assert.equal(viaStdin.stderr, '')
  assert.equal(viaStdin.stdout.includes(secretStdin), false)
  const parsed = JSON.parse(viaStdin.stdout)
  assert.equal(parsed.success, true)
  assert.equal(parsed.data.revokedSessionCount, 3)
  assert.deepEqual(received[0], {
    method: 'POST',
    url: '/api/v1/platform/users/reset-password',
    body: { email: 'member@example.test', newPassword: secretStdin },
  })

  const secretEnv = 'ResetViaEnv2026!'
  const viaEnv = await execute(['user', 'reset-password', '--email', 'member@example.test', '--yes'], {
    DEV_OPS_SERVER: server,
    DEV_OPS_TOKEN: TOKEN,
    DEV_OPS_RESET_PASSWORD: secretEnv,
  })
  assert.equal(viaEnv.code, 0, viaEnv.stderr)
  assert.equal(viaEnv.stdout.includes(secretEnv), false)
  assert.equal(viaEnv.stderr, '')
  assert.deepEqual(received[1]?.body, { email: 'member@example.test', newPassword: secretEnv })
})

test('user reset-password 遇到服务端权限拒绝或用户不存在时返回退出码 1 且不泄露密码', async (t) => {
  const server = await startStubServer(t, (_request, response) => {
    response.end(failureEnvelope('FORBIDDEN', '需要平台管理员权限'))
  })
  const secret = 'ForbiddenSecret2026!'
  const result = await execute(
    ['user', 'reset-password', '--email', 'member@example.test', '--password-stdin', '--yes', '--json'],
    { DEV_OPS_SERVER: server, DEV_OPS_TOKEN: TOKEN },
    secret,
  )
  assert.equal(result.code, 1)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr.includes(secret), false)
  assert.match(result.stderr, /FORBIDDEN/)
})
