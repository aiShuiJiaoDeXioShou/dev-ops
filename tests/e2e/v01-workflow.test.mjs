import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createHttpApp } from '../../apps/server/dist/bootstrap/create-http-app.js'
import { loadConfig } from '../../apps/server/dist/platform/config/env.js'
import { migrateDatabase } from '../../apps/server/dist/platform/database/migrate.js'
import { seedRootAccount } from '../../apps/server/dist/modules/identity/identity.seed.js'
import { runDevops } from './support/devops-cli.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const requireFromServer = createRequire(join(root, 'apps/server/package.json'))
const { Client } = requireFromServer('pg')

async function readEnvFile(relativePath) {
  try {
    const text = await readFile(join(root, relativePath), 'utf8')
    const values = {}
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const index = trimmed.indexOf('=')
      if (index <= 0) continue
      values[trimmed.slice(0, index)] = trimmed.slice(index + 1)
    }
    return values
  } catch {
    return {}
  }
}

function tokenFromMail(text) {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(text)
  assert.ok(match?.[1], '邀请邮件应包含 token')
  return decodeURIComponent(match[1])
}

test('真实 HTTP：邀请 → 项目 → 统一事项 → 提交验证与截图 → 打回重提 → 验收通过', { timeout: 120_000 }, async (t) => {
  const env = { ...(await readEnvFile('apps/server/.env.database')), ...(await readEnvFile('apps/server/.env')) }
  const runtimeValue = process.env.DATABASE_URL ?? env.DATABASE_URL
  const migrationValue = process.env.MIGRATION_DATABASE_URL ?? env.MIGRATION_DATABASE_URL
  const adminPassword = process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD
  if (!runtimeValue || !migrationValue || !adminPassword) {
    t.skip('未提供本机数据库环境，跳过真实 e2e')
    return
  }
  const runtimeUrl = new URL(runtimeValue)
  const migrationUrl = new URL(migrationValue)
  if (runtimeUrl.hostname !== '127.0.0.1' || migrationUrl.host !== runtimeUrl.host) {
    t.skip('仅在本机 Compose 数据库执行')
    return
  }

  const databaseName = `dev_ops_e2e_${randomBytes(8).toString('hex')}`
  const cleanup = []
  t.after(async () => {
    const errors = []
    for (const dispose of cleanup.reverse()) {
      try {
        await dispose()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, 'e2e 清理失败')
  })
  const admin = new Client({
    host: runtimeUrl.hostname,
    port: Number(runtimeUrl.port || '5432'),
    user: 'postgres',
    password: adminPassword,
    database: 'postgres',
    connectionTimeoutMillis: 5_000,
  })
  await admin.connect()
  cleanup.push(() => admin.end())
  await admin.query(`CREATE DATABASE "${databaseName}" OWNER dev_ops_migrator`)
  cleanup.push(() => admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`))
  await admin.query(`REVOKE ALL ON DATABASE "${databaseName}" FROM PUBLIC`)
  await admin.query(`GRANT CONNECT ON DATABASE "${databaseName}" TO dev_ops_app`)
  runtimeUrl.pathname = `/${databaseName}`
  migrationUrl.pathname = `/${databaseName}`
  await migrateDatabase(migrationUrl.href)

  const mailer = {
    sent: [],
    async send(message) {
      this.sent.push(message)
    },
  }
  const localFiles = await mkdtemp(join(tmpdir(), 'devops-cli-items-'))
  cleanup.push(() => rm(localFiles, { recursive: true, force: true }))
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: runtimeUrl.href,
    AUTH_SECRET: env.AUTH_SECRET ?? 'e2e-auth-secret-at-least-32-characters',
    APP_ORIGIN: 'http://127.0.0.1:5173',
    AUTH_TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
    DB_STATEMENT_TIMEOUT_MS: '2000',
    DB_LOCK_TIMEOUT_MS: '1000',
    ATTACHMENT_STORAGE_DIR: join(localFiles, 'attachment-data'),
  })
  const app = createHttpApp(config, { mailer })
  cleanup.push(() => app.close())
  const address = await app.listen({ port: 0, host: '127.0.0.1' })

  let cookieJar = ''
  async function request(path, options = {}) {
    const headers = { accept: 'application/json', ...(options.headers ?? {}) }
    if (cookieJar) headers.cookie = cookieJar
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(`${address}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    if (cookies.length > 0) {
      const jar = new Map(
        cookieJar
          .split('; ')
          .filter(Boolean)
          .map((item) => [item.split('=')[0], item]),
      )
      for (const cookie of cookies) {
        const pair = cookie.split(';')[0]
        jar.set(pair.split('=')[0], pair)
      }
      cookieJar = [...jar.values()].join('; ')
    }
    const body = await response.json()
    return { status: response.status, body }
  }

  const rootEmail = `root-${randomBytes(4).toString('hex')}@example.test`
  const rootPassword = 'root-password-123'
  await seedRootAccount(app.db, app.auth, rootEmail, rootPassword)
  const rootSignIn = await request('/api/v1/auth/sign-in/email', {
    method: 'POST',
    body: { email: rootEmail, password: rootPassword },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(rootSignIn.status, 200, JSON.stringify(rootSignIn.body))

  const teamName = `e2e-${randomBytes(3).toString('hex')}`
  const adminEmail = `admin-${randomBytes(3).toString('hex')}@example.test`
  const createdTeam = await request('/api/v1/platform/teams', { method: 'POST', body: { name: teamName, adminEmail } })
  assert.equal(createdTeam.body.success, true, JSON.stringify(createdTeam.body))
  const teamId = createdTeam.body.data.team.id
  const adminToken = tokenFromMail(mailer.sent.at(-1).text)
  const publicInvite = await request(`/api/v1/invitations/${adminToken}`)
  assert.equal(publicInvite.body.data.teamName, teamName)
  const acceptedAdmin = await request(`/api/v1/invitations/${adminToken}/accept`, {
    method: 'POST',
    body: { password: 'admin-password-123', name: '管理员' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(acceptedAdmin.body.success, true, JSON.stringify(acceptedAdmin.body))
  const savedAdminCookie = cookieJar

  const devEmail = `dev-${randomBytes(3).toString('hex')}@example.test`
  const invitedDev = await request(`/api/v1/teams/${teamId}/invitations`, {
    method: 'POST',
    body: { email: devEmail, role: 'developer' },
  })
  assert.equal(invitedDev.body.success, true, JSON.stringify(invitedDev.body))
  const devToken = tokenFromMail(mailer.sent.at(-1).text)
  const acceptedDev = await request(`/api/v1/invitations/${devToken}/accept`, {
    method: 'POST',
    body: { password: 'dev-password-123', name: '开发者' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(acceptedDev.body.success, true, JSON.stringify(acceptedDev.body))
  const devUser = acceptedDev.body.data
  cookieJar = savedAdminCookie
  const adminTeams = await request('/api/v1/me/teams')
  assert.equal(adminTeams.body.data.teams[0].role, 'admin')

  // 管理员会话创建项目。
  cookieJar = savedAdminCookie
  const createdProject = await request(`/api/v1/teams/${teamId}/projects`, {
    method: 'POST',
    body: { name: 'E2E 项目' },
  })
  assert.equal(createdProject.body.success, true, JSON.stringify(createdProject.body))
  const projectId = createdProject.body.data.id

  const createdItem = await request(`/api/v1/projects/${projectId}/work-items`, {
    method: 'POST',
    body: {
      type: 'feature',
      title: 'E2E 登录',
      descriptionMarkdown: '正文',
      assigneeUserId: devUser.userId,
    },
  })
  assert.equal(createdItem.body.success, true, JSON.stringify(createdItem.body))
  const workItem = createdItem.body.data
  assert.equal(workItem.number, 1)

  // 切到开发者通过 CLI 上传附件、维护清单并提交验证。
  cookieJar = acceptedDev.body.cookie ?? ''
  const devSignIn = await request('/api/v1/auth/sign-in/email', {
    method: 'POST',
    body: { email: devEmail, password: 'dev-password-123' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(devSignIn.status, 200)
  const issued = await request('/api/v1/me/tokens', { method: 'POST', body: { name: '事项 CLI 验收' } })
  assert.equal(issued.body.success, true)
  const cli = { server: address, team: teamId, token: issued.body.data.token }

  const source = join(localFiles, 'evidence.png')
  await writeFile(source, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const { attachment } = await runDevops(cli, [
    'attachment',
    'upload',
    projectId,
    '--file',
    source,
    '--content-type',
    'image/png',
    '--stage',
    'verification',
    '--kind',
    'screenshot',
  ])
  assert.equal(attachment.stage, 'verification')
  assert.equal(attachment.kind, 'screenshot')

  const checklist = [{ id: 't1', title: '完成登录接口', done: true }]
  const checklistFile = join(localFiles, 'checklist.json')
  await writeFile(checklistFile, JSON.stringify(checklist))
  const edited = await runDevops(cli, ['item', 'update', workItem.id, '--checklist-file', checklistFile])
  assert.deepEqual(edited.checklist, checklist)

  const download = join(localFiles, 'download.png')
  await runDevops(cli, ['attachment', 'download', attachment.id, '--output', download])
  assert.equal((await readFile(download)).length, 8)

  const started = await runDevops(cli, ['item', 'start', workItem.id])
  assert.equal(started.status, 'in_progress')

  const submitted = await runDevops(cli, [
    'item',
    'submit',
    workItem.id,
    '--summary',
    '登录页完成并已自测',
    '--check',
    'pnpm check:passed',
    '--attachment',
    attachment.id,
  ])
  assert.equal(submitted.item.status, 'in_review')
  assert.equal(submitted.verification.round, 1)
  assert.equal(submitted.verification.attachments[0].id, attachment.id)

  // 创建关联 Bug 事项并与主需求双向关联。
  cookieJar = savedAdminCookie
  const createdBug = await request(`/api/v1/projects/${projectId}/work-items`, {
    method: 'POST',
    body: {
      type: 'bug',
      title: 'E2E 登录闪退',
      descriptionMarkdown: '## 现象\n闪退',
      status: 'in_progress',
      assigneeUserId: devUser.userId,
      linkedItemIds: [workItem.id],
    },
  })
  assert.equal(createdBug.body.success, true, JSON.stringify(createdBug.body))
  const bug = createdBug.body.data
  assert.equal(bug.number, 2)
  assert.equal(bug.status, 'in_progress')
  assert.equal(bug.linkedItems[0].id, workItem.id)

  // 管理员打回一次，开发者再次提交后管理员一键验收通过。
  const rejected = await request(`/api/v1/work-items/${workItem.id}/review`, {
    method: 'POST',
    body: { version: submitted.item.version, decision: 'reject', note: '请补充移动端截图' },
  })
  assert.equal(rejected.body.data.status, 'in_progress', JSON.stringify(rejected.body))

  const resubmitted = await runDevops(cli, [
    'item',
    'submit',
    workItem.id,
    '--summary',
    '已补充移动端截图',
    '--check',
    '移动端核对:passed',
  ])
  assert.equal(resubmitted.verification.round, 2)
  assert.equal(resubmitted.item.status, 'in_review')

  const approved = await request(`/api/v1/work-items/${workItem.id}/review`, {
    method: 'POST',
    body: { version: resubmitted.item.version, decision: 'approve', note: '验收通过' },
  })
  assert.equal(approved.body.data.status, 'done', JSON.stringify(approved.body))

  const ready = await request('/api/v1/ready')
  assert.equal(ready.body.success, true)
})
