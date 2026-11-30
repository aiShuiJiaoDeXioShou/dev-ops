import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { loadConfig } from '../../src/platform/config/env.ts'
import { migrateDatabase } from '../../src/platform/database/migrate.ts'
import { team, teamMember } from '../../src/modules/identity/identity.tables.ts'
import { project } from '../../src/modules/projects/projects.tables.ts'
import { createAuthenticatedUser } from '../support/auth.ts'
import { FakeMailer } from '../support/fake-mailer.ts'

test(
  '统一事项全生命周期：编号、筛选统计、多轮验证、打回重提、一键验收、双向关联与权限',
  { timeout: 90_000 },
  async (t) => {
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

    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: runtimeUrl.href,
      AUTH_SECRET: 'test-auth-secret-at-least-32-characters',
      APP_ORIGIN: 'http://localhost:5173',
      AUTH_TRUSTED_ORIGINS: 'http://localhost:5173',
      DB_STATEMENT_TIMEOUT_MS: '1000',
      DB_LOCK_TIMEOUT_MS: '100',
    })
    const app = createHttpApp(config, { mailer: new FakeMailer() })
    cleanup.push(async () => {
      await app.close()
    })

    const adminUser = await createAuthenticatedUser(app, { name: '管理员' })
    const devUser = await createAuthenticatedUser(app, { name: '开发者' })
    const viewerUser = await createAuthenticatedUser(app, { name: '浏览者' })
    const teamId = randomUUID()
    await app.db
      .insert(team)
      .values({ id: teamId, name: `team-${randomBytes(3).toString('hex')}`, created_by_user_id: adminUser.userId })
    await app.db.insert(teamMember).values([
      { id: randomUUID(), team_id: teamId, user_id: adminUser.userId, role: 'admin', status: 'active' },
      { id: randomUUID(), team_id: teamId, user_id: devUser.userId, role: 'developer', status: 'active' },
      { id: randomUUID(), team_id: teamId, user_id: viewerUser.userId, role: 'viewer', status: 'active' },
    ])
    const projectId = randomUUID()
    await app.db.insert(project).values({
      id: projectId,
      team_id: teamId,
      name: '统一事项项目',
      owner_user_id: adminUser.userId,
      created_by_user_id: adminUser.userId,
    })

    // 浏览者不可创建事项。
    const viewerCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/work-items`,
      payload: { type: 'feature', title: '越权创建' },
      headers: { cookie: viewerUser.cookie },
    })
    assert.equal(viewerCreate.json().code, 'FORBIDDEN')

    // 创建需求 #1（todo）与 Bug #2（直接 in_progress 并关联 #1）。
    const createdFeature = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/work-items`,
      payload: {
        type: 'feature',
        title: '首屏截图画廊',
        descriptionMarkdown: '在详情首屏展示最新验证截图',
        assigneeUserId: devUser.userId,
        checklist: [{ id: 't1', title: '后端验证接口', done: false }],
      },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(createdFeature.json().success, true, createdFeature.body)
    let item = createdFeature.json().data
    assert.equal(item.number, 1)
    assert.equal(item.status, 'todo')

    const createdBug = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/work-items`,
      payload: {
        type: 'bug',
        title: '缩略图内存未释放',
        status: 'in_progress',
        linkedItemIds: [item.id],
      },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(createdBug.json().success, true, createdBug.body)
    const bugItem = createdBug.json().data
    assert.equal(bugItem.number, 2)
    assert.equal(bugItem.status, 'in_progress')
    assert.equal(bugItem.linkedItems[0].id, item.id)

    // 列表筛选与 counts 统计（支持 #编号 搜索）。
    const listAll = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/work-items`,
      headers: { cookie: viewerUser.cookie },
    })
    assert.deepEqual(listAll.json().data.counts, {
      all: 2,
      feature: 1,
      bug: 1,
      chore: 0,
      todo: 1,
      inProgress: 1,
      inReview: 0,
      done: 0,
      cancelled: 0,
    })
    const searchByNumber = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/work-items?search=%232`,
      headers: { cookie: viewerUser.cookie },
    })
    assert.equal(searchByNumber.json().data.total, 1)
    assert.equal(searchByNumber.json().data.items[0].id, bugItem.id)

    // 开始处理：todo -> in_progress。
    const started = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/start`,
      payload: { version: item.version },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(started.json().data.status, 'in_progress')
    item = started.json().data

    // 提交草稿验证：记录第 1 轮，但状态仍保持 in_progress。
    const draftSubmit = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/submit`,
      payload: {
        version: item.version,
        summary: '中期检查记录',
        commits: [{ sha: '1111111aaaaaaa', subject: 'wip: 接口草稿', pushed: false }],
        diffStat: '2 files changed, +40 -5',
        checks: [{ name: 'pnpm typecheck', status: 'passed' }],
        draft: true,
      },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(draftSubmit.json().success, true, draftSubmit.body)
    assert.equal(draftSubmit.json().data.item.status, 'in_progress')
    assert.equal(draftSubmit.json().data.verification.round, 1)
    item = draftSubmit.json().data.item

    // 正式提交验收：进入 in_review，轮次为 2。
    const submitted = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/submit`,
      payload: {
        version: item.version,
        summary: '完成全部改动与自测',
        commits: [{ sha: '2222222bbbbbbb', subject: 'feat: 首屏画廊', pushed: true }],
        checks: [
          { name: 'pnpm check', status: 'passed' },
          { name: '移动端截图', status: 'skipped', note: '待补充' },
        ],
      },
      headers: { cookie: devUser.cookie, 'idempotency-key': 'submit-round-2' },
    })
    assert.equal(submitted.json().success, true, submitted.body)
    assert.equal(submitted.json().data.item.status, 'in_review')
    assert.equal(submitted.json().data.verification.round, 2)
    item = submitted.json().data.item

    // 重复幂等键冲突。
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/submit`,
      payload: { version: item.version - 1, summary: '重复提交' },
      headers: { cookie: devUser.cookie, 'idempotency-key': 'submit-round-2' },
    })
    assert.equal(replay.json().code, 'IDEMPOTENCY_CONFLICT')

    // 打回修改：in_review -> in_progress，第 2 轮标记为 rejected。
    const rejected = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/review`,
      payload: { version: item.version, decision: 'reject', note: '请补充 390px 截图' },
      headers: { cookie: adminUser.cookie },
    })
    assert.equal(rejected.json().data.status, 'in_progress', rejected.body)
    item = rejected.json().data
    const latestRejected = item.verifications.find((v: { round: number }) => v.round === 2)
    assert.equal(latestRejected.verdict, 'rejected')
    assert.equal(latestRejected.reviewNote, '请补充 390px 截图')

    // 再次提交并一键验收通过：in_progress -> in_review -> done。
    const resubmitted = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/submit`,
      payload: { version: item.version, summary: '已补齐移动端截图' },
      headers: { cookie: devUser.cookie },
    })
    item = resubmitted.json().data.item
    assert.equal(resubmitted.json().data.verification.round, 3)

    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/review`,
      payload: { version: item.version, decision: 'approve' },
      headers: { cookie: adminUser.cookie },
    })
    assert.equal(approved.json().data.status, 'done', approved.body)
    item = approved.json().data

    // 版本冲突、重新打开、取消、恢复。
    const conflict = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/reopen`,
      payload: { version: 1 },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(conflict.json().code, 'VERSION_CONFLICT')

    const reopened = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/reopen`,
      payload: { version: item.version, reason: '补充细节' },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(reopened.json().data.status, 'in_progress')
    item = reopened.json().data

    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/cancel`,
      payload: { version: item.version, reason: '需求取消' },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(cancelled.json().data.status, 'cancelled')
    item = cancelled.json().data

    const restored = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/restore`,
      payload: { version: item.version },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(restored.json().data.status, 'todo')
    item = restored.json().data

    // 解除关联后重新关联；禁止自关联与重复关联。
    const selfLink = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/links`,
      payload: { version: item.version, targetItemId: item.id },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(selfLink.json().code, 'VALIDATION_ERROR')

    const unlinked = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/links/${bugItem.id}/remove`,
      payload: { version: item.version },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(unlinked.json().success, true, unlinked.body)
    assert.equal(unlinked.json().data.linkedItems.length, 0)
    item = unlinked.json().data

    const relinked = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/links`,
      payload: { version: item.version, targetItemId: bugItem.id },
      headers: { cookie: devUser.cookie },
    })
    assert.equal(relinked.json().success, true, relinked.body)
    assert.equal(relinked.json().data.linkedItems[0].id, bugItem.id)

    // 评论与操作记录读取。
    const comment = await app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${item.id}/comments`,
      payload: { bodyMarkdown: '验收记录清晰' },
      headers: { cookie: adminUser.cookie },
    })
    assert.equal(comment.json().success, true)
    const comments = await app.inject({
      method: 'GET',
      url: `/api/v1/work-items/${item.id}/comments`,
      headers: { cookie: viewerUser.cookie },
    })
    assert.equal(comments.json().data.total, 1)
    const activities = await app.inject({
      method: 'GET',
      url: `/api/v1/work-items/${item.id}/activities`,
      headers: { cookie: viewerUser.cookie },
    })
    assert.ok(activities.json().data.total >= 5)
  },
)
