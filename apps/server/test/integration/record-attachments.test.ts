import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'
import { Client } from 'pg'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { loadConfig } from '../../src/platform/config/env.ts'
import { migrateDatabase } from '../../src/platform/database/migrate.ts'
import { team, teamMember } from '../../src/modules/identity/identity.tables.ts'
import { project } from '../../src/modules/projects/projects.tables.ts'
import { attachment } from '../../src/modules/attachments/attachments.tables.ts'
import { createAttachmentStorageFixture } from '../support/attachment-storage.ts'
import { createAuthenticatedUser } from '../support/auth.ts'
import { FakeMailer } from '../support/fake-mailer.ts'

test('统一事项的附件绑定、context/verification 分阶段隔离、增量追加与权限校验', { timeout: 120_000 }, async (t) => {
  const cleanup: Array<() => Promise<unknown>> = []
  t.after(async () => {
    const errors: unknown[] = []
    for (const dispose of cleanup.reverse()) {
      try {
        await dispose()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, '测试资源清理失败')
  })

  const runtimeValue = process.env.DATABASE_URL
  const migrationValue = process.env.MIGRATION_DATABASE_URL
  const adminPassword = process.env.POSTGRES_PASSWORD
  assert.ok(runtimeValue && migrationValue && adminPassword, '请先执行 db:setup 和 db:up')
  const runtimeUrl = new URL(runtimeValue)
  const migrationUrl = new URL(migrationValue)
  assert.equal(runtimeUrl.hostname, '127.0.0.1', '集成测试仅允许本机 Compose 数据库')
  assert.equal(migrationUrl.host, runtimeUrl.host)
  assert.equal(runtimeUrl.username, 'dev_ops_app')
  assert.equal(migrationUrl.username, 'dev_ops_migrator')

  const databaseName = `dev_ops_test_${randomBytes(8).toString('hex')}`
  const admin = new Client({
    host: runtimeUrl.hostname,
    port: Number(runtimeUrl.port || '5432'),
    user: 'postgres',
    password: adminPassword,
    database: 'postgres',
    connectionTimeoutMillis: 5_000,
  })
  await admin.connect()
  cleanup.push(async () => {
    await admin.end()
  })
  await admin.query(`CREATE DATABASE "${databaseName}" OWNER dev_ops_migrator`)
  cleanup.push(async () => {
    await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`)
  })
  await admin.query(`REVOKE ALL ON DATABASE "${databaseName}" FROM PUBLIC`)
  await admin.query(`GRANT CONNECT ON DATABASE "${databaseName}" TO dev_ops_app`)
  runtimeUrl.pathname = `/${databaseName}`
  migrationUrl.pathname = `/${databaseName}`
  await migrateDatabase(migrationUrl.href)

  const storageFixture = await createAttachmentStorageFixture()
  cleanup.push(() => storageFixture.cleanup())

  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: runtimeUrl.href,
    AUTH_SECRET: 'test-auth-secret-at-least-32-characters',
    APP_ORIGIN: 'http://localhost:5173',
    AUTH_TRUSTED_ORIGINS: 'http://localhost:5173',
    DB_STATEMENT_TIMEOUT_MS: '5000',
    DB_LOCK_TIMEOUT_MS: '1000',
    ATTACHMENT_STORAGE_DIR: storageFixture.rootDir,
  })
  const app = createHttpApp(config, { mailer: new FakeMailer() })
  cleanup.push(async () => {
    await app.close()
  })

  const adminUser = await createAuthenticatedUser(app, { name: '团队管理员' })
  const devUser = await createAuthenticatedUser(app, { name: '开发者' })
  const teamId = randomUUID()
  await app.db.insert(team).values({
    id: teamId,
    name: `team-${randomBytes(3).toString('hex')}`,
    created_by_user_id: adminUser.userId,
  })
  await app.db.insert(teamMember).values([
    { id: randomUUID(), team_id: teamId, user_id: adminUser.userId, role: 'admin', status: 'active' },
    { id: randomUUID(), team_id: teamId, user_id: devUser.userId, role: 'developer', status: 'active' },
  ])
  const projectId = randomUUID()
  const otherProjectId = randomUUID()
  await app.db.insert(project).values([
    {
      id: projectId,
      team_id: teamId,
      name: '附件绑定项目',
      owner_user_id: adminUser.userId,
      created_by_user_id: adminUser.userId,
    },
    {
      id: otherProjectId,
      team_id: teamId,
      name: '同团队其他项目',
      owner_user_id: adminUser.userId,
      created_by_user_id: adminUser.userId,
    },
  ])

  async function upload(
    cookie: string,
    options: { projectId?: string; fileName?: string; contentType?: string; stage?: string; kind?: string } = {},
  ) {
    const bytes = Buffer.from(`附件内容-${randomUUID()}`)
    const headers: Record<string, string> = {
      cookie,
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(options.fileName ?? '证据.txt'),
      'x-file-type': options.contentType ?? 'text/plain',
      'content-length': String(bytes.length),
    }
    if (options.stage) headers['x-attachment-stage'] = options.stage
    if (options.kind) headers['x-attachment-kind'] = options.kind
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${options.projectId ?? projectId}/attachments`,
      payload: bytes,
      headers,
    })
    assert.equal(response.statusCode, 200, response.body)
    const body = response.json()
    assert.equal(body.success, true, response.body)
    return body.data.attachment as {
      id: string
      fileName: string
      sizeBytes: number
      sha256: string
      stage: string
      kind: string
    }
  }

  async function attachmentStatus(attachmentId: string) {
    const [row] = await app.db
      .select({ status: attachment.status })
      .from(attachment)
      .where(eq(attachment.id, attachmentId))
    return row?.status
  }

  const contextA = await upload(devUser.cookie, {
    fileName: '设计稿A.html',
    contentType: 'text/html',
    stage: 'context',
  })
  const contextB = await upload(devUser.cookie, { fileName: '需求说明B.txt' })
  assert.equal(contextA.stage, 'context')
  assert.equal(contextA.kind, 'design')

  const created = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/work-items`,
    payload: {
      type: 'feature',
      title: '带附件的统一事项',
      descriptionMarkdown: '正文',
      status: 'in_progress',
      attachmentIds: [contextA.id, contextB.id],
    },
    headers: { cookie: devUser.cookie },
  })
  assert.equal(created.statusCode, 200, created.body)
  const item = created.json().data
  const itemId = item.id as string
  assert.deepEqual(item.attachments.map((att: { id: string }) => att.id).sort(), [contextA.id, contextB.id].sort())
  assert.equal(await attachmentStatus(contextA.id), 'bound')

  // 提交验证截图（stage=verification）后，再覆盖编辑 context attachmentIds 不应误删验证截图。
  const shot = await upload(devUser.cookie, {
    fileName: 'desktop-1440.png',
    contentType: 'image/png',
    stage: 'verification',
    kind: 'screenshot',
  })
  assert.equal(shot.stage, 'verification')
  assert.equal(shot.kind, 'screenshot')

  const submitted = await app.inject({
    method: 'POST',
    url: `/api/v1/work-items/${itemId}/submit`,
    payload: {
      version: 1,
      summary: '附带验收截图',
      attachmentIds: [shot.id],
    },
    headers: { cookie: devUser.cookie },
  })
  assert.equal(submitted.json().success, true, submitted.body)
  assert.equal(submitted.json().data.item.status, 'in_review')
  assert.equal(submitted.json().data.verification.attachments[0].id, shot.id)

  const contextC = await upload(devUser.cookie, { fileName: '补充设计.txt' })
  const updated = await app.inject({
    method: 'POST',
    url: `/api/v1/work-items/${itemId}/update`,
    payload: { version: submitted.json().data.item.version, attachmentIds: [contextA.id, contextC.id] },
    headers: { cookie: devUser.cookie },
  })
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal(updated.json().success, true, updated.body)
  assert.deepEqual(
    updated
      .json()
      .data.attachments.map((att: { id: string }) => att.id)
      .sort(),
    [contextA.id, contextC.id, shot.id].sort(),
    '覆盖 context 附件列表时必须完整保留 verification 截图',
  )
  assert.equal(await attachmentStatus(contextB.id), 'removed')
  assert.equal(await attachmentStatus(shot.id), 'bound')

  // 增量追加附件不影响已有附件。
  const extra = await upload(devUser.cookie, { fileName: '增量截图.png', contentType: 'image/png' })
  const appended = await app.inject({
    method: 'POST',
    url: `/api/v1/work-items/${itemId}/update`,
    payload: {
      version: updated.json().data.version,
      addAttachmentIds: [extra.id],
      addAttachmentStage: 'verification',
    },
    headers: { cookie: devUser.cookie },
  })
  assert.equal(appended.json().success, true, appended.body)
  assert.equal(appended.json().data.attachments.length, 4)

  // 跨项目附件绑定必须失败且保留原临时状态。
  const crossProjectAttachment = await upload(devUser.cookie, { projectId: otherProjectId, fileName: '跨项目.txt' })
  const crossProject = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/work-items`,
    payload: { type: 'bug', title: '跨项目附件', attachmentIds: [crossProjectAttachment.id] },
    headers: { cookie: devUser.cookie },
  })
  assert.equal(crossProject.json().code, 'ATTACHMENT_INVALID')
  assert.equal(await attachmentStatus(crossProjectAttachment.id), 'temp')

  // 开发者不能通过覆盖 attachmentIds 移除他人上传的附件，整次更新回滚。
  const adminAttachment = await upload(adminUser.cookie, { fileName: '管理员上传.txt' })
  const adminItem = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/work-items`,
    payload: { type: 'chore', title: '管理员事项', attachmentIds: [adminAttachment.id] },
    headers: { cookie: adminUser.cookie },
  })
  const adminItemId = adminItem.json().data.id as string
  const forbiddenRemove = await app.inject({
    method: 'POST',
    url: `/api/v1/work-items/${adminItemId}/update`,
    payload: { version: 1, attachmentIds: [] },
    headers: { cookie: devUser.cookie },
  })
  assert.equal(forbiddenRemove.json().code, 'FORBIDDEN')
  assert.equal(await attachmentStatus(adminAttachment.id), 'bound', '越权移除应整体回滚')
})
