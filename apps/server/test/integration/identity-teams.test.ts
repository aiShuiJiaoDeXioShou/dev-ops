import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { loadConfig } from '../../src/platform/config/env.ts'
import { migrateDatabase } from '../../src/platform/database/migrate.ts'
import { seedRootAccount } from '../../src/modules/identity/identity.seed.ts'
import { FakeMailer } from '../support/fake-mailer.ts'

function cookiesFrom(header: string | string[] | undefined): string {
  if (header === undefined) return ''
  const values = Array.isArray(header) ? header : [header]
  return values
    .flatMap((value) => value.split(/,(?=[^;]+=)/))
    .map((value) => value.trim().split(';')[0])
    .filter(Boolean)
    .join('; ')
}

function tokenFromMail(mailer: FakeMailer): string {
  const mail = mailer.sent.at(-1)
  assert.ok(mail, '应已发送邀请邮件')
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(mail.text)
  assert.ok(match?.[1], '邀请邮件应包含 token')
  return decodeURIComponent(match[1])
}

test('团队邀请、开通、角色与最后管理员保护通过真实 HTTP 与数据库验证', { timeout: 90_000 }, async (t) => {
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
  const mailer = new FakeMailer()
  const app = createHttpApp(config, { mailer })
  cleanup.push(async () => {
    await app.close()
  })

  const rootEmail = `root-${randomBytes(4).toString('hex')}@example.test`
  await seedRootAccount(app.db, app.auth, rootEmail, 'root-password-123')
  const rootSignIn = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in/email',
    payload: { email: rootEmail, password: 'root-password-123' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(rootSignIn.statusCode, 200, rootSignIn.body)
  const rootCookie = cookiesFrom(rootSignIn.headers['set-cookie'])

  const teamName = `team-${randomBytes(3).toString('hex')}`
  const adminEmail = `admin-${randomBytes(3).toString('hex')}@example.test`
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/platform/teams',
    payload: { name: teamName, adminEmail },
    headers: { cookie: rootCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(created.statusCode, 200, created.body)
  const createdBody = created.json()
  assert.equal(createdBody.success, true)
  assert.equal(createdBody.data.team.name, teamName)
  const teamId = createdBody.data.team.id as string
  const adminToken = tokenFromMail(mailer)

  const publicInvitation = await app.inject(`/api/v1/invitations/${adminToken}`)
  assert.equal(publicInvitation.statusCode, 200)
  assert.equal(publicInvitation.json().data.teamName, teamName)

  const accepted = await app.inject({
    method: 'POST',
    url: `/api/v1/invitations/${adminToken}/accept`,
    payload: { password: 'admin-password-123', name: '管理员' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(accepted.statusCode, 200, accepted.body)
  assert.equal(accepted.json().success, true)
  const adminCookie = cookiesFrom(accepted.headers['set-cookie'])
  assert.ok(adminCookie.length > 0)

  const myTeams = await app.inject({ method: 'GET', url: '/api/v1/me/teams', headers: { cookie: adminCookie } })
  assert.equal(myTeams.json().success, true)
  assert.equal(myTeams.json().data.teams[0].role, 'admin')
  assert.equal(myTeams.json().data.isPlatformAdmin, false)

  // 平台管理员身份由 /me/teams 透出；root 账号在 seed 时写入 platform_admin。
  const rootTeams = await app.inject({ method: 'GET', url: '/api/v1/me/teams', headers: { cookie: rootCookie } })
  assert.equal(rootTeams.json().success, true)
  assert.equal(rootTeams.json().data.isPlatformAdmin, true)

  // 管理员邀请开发者；开发者接受后只读接口可用，管理接口被拒绝。
  const devEmail = `dev-${randomBytes(3).toString('hex')}@example.test`
  const invitedDev = await app.inject({
    method: 'POST',
    url: `/api/v1/teams/${teamId}/invitations`,
    payload: { email: devEmail, role: 'developer' },
    headers: { cookie: adminCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(invitedDev.statusCode, 200, invitedDev.body)
  assert.equal(invitedDev.json().success, true)
  const devToken = tokenFromMail(mailer)
  const devAccepted = await app.inject({
    method: 'POST',
    url: `/api/v1/invitations/${devToken}/accept`,
    payload: { password: 'dev-password-123', name: '开发者' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(devAccepted.statusCode, 200, devAccepted.body)
  const devCookie = cookiesFrom(devAccepted.headers['set-cookie'])

  const devInviteAttempt = await app.inject({
    method: 'POST',
    url: `/api/v1/teams/${teamId}/invitations`,
    payload: { email: `other-${randomBytes(3).toString('hex')}@example.test`, role: 'viewer' },
    headers: { cookie: devCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(devInviteAttempt.statusCode, 200)
  assert.equal(devInviteAttempt.json().success, false)
  assert.equal(devInviteAttempt.json().code, 'FORBIDDEN')

  // 最后一位管理员不能被停用或降级。
  const members = await app.inject({
    method: 'GET',
    url: `/api/v1/teams/${teamId}/members`,
    headers: { cookie: adminCookie },
  })
  const adminMember = members.json().data.find((member: { email: string }) => member.email === adminEmail)
  assert.ok(adminMember)
  const lastAdmin = await app.inject({
    method: 'POST',
    url: `/api/v1/teams/${teamId}/members/${adminMember.userId}/update`,
    payload: { status: 'disabled' },
    headers: { cookie: adminCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(lastAdmin.statusCode, 200)
  assert.equal(lastAdmin.json().success, false)
  assert.equal(lastAdmin.json().code, 'LAST_ADMIN_PROTECTED')

  // 忘记密码：请求重置邮件并通过邮件中的 token 完成重置，再用新密码登录。
  const resetRequest = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/request-password-reset',
    payload: { email: devEmail, redirectTo: `${config.APP_ORIGIN}/reset-password` },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(resetRequest.statusCode, 200, resetRequest.body)
  const resetMail = mailer.sent.at(-1)
  assert.ok(resetMail, '应发送重置密码邮件')
  const resetToken = /reset-password\?token=([A-Za-z0-9_-]+)/.exec(resetMail.text)?.[1]
  assert.ok(resetToken, '重置邮件应包含 token')
  const resetResponse = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/reset-password',
    payload: { token: decodeURIComponent(resetToken), newPassword: 'new-password-456' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(resetResponse.statusCode, 200, resetResponse.body)
  const relogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in/email',
    payload: { email: devEmail, password: 'new-password-456' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(relogin.statusCode, 200, relogin.body)
  assert.equal(relogin.json().user.email, devEmail)

  // 同一邮箱重复待接受邀请应返回业务冲突（HTTP 200 + DUPLICATE_RELATION），
  // 不能被 Drizzle 包装的唯一约束错误冒泡成 500。
  const duplicateInviteEmail = `dup-${randomBytes(3).toString('hex')}@example.test`
  const firstInvite = await app.inject({
    method: 'POST',
    url: `/api/v1/teams/${teamId}/invitations`,
    payload: { email: duplicateInviteEmail, role: 'viewer' },
    headers: { cookie: adminCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(firstInvite.json().success, true, firstInvite.body)
  const duplicateInvite = await app.inject({
    method: 'POST',
    url: `/api/v1/teams/${teamId}/invitations`,
    payload: { email: duplicateInviteEmail, role: 'viewer' },
    headers: { cookie: adminCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(duplicateInvite.statusCode, 200)
  assert.equal(duplicateInvite.json().success, false)
  assert.equal(duplicateInvite.json().code, 'DUPLICATE_RELATION')

  // 跨团队访问被拒绝。
  const secondTeam = `team-${randomBytes(3).toString('hex')}`
  const secondCreated = await app.inject({
    method: 'POST',
    url: '/api/v1/platform/teams',
    payload: { name: secondTeam, adminEmail: `admin2-${randomBytes(3).toString('hex')}@example.test` },
    headers: { cookie: rootCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(secondCreated.json().success, true, secondCreated.body)
  const secondTeamId = secondCreated.json().data.team.id as string
  const crossTeam = await app.inject({
    method: 'GET',
    url: `/api/v1/teams/${secondTeamId}/members`,
    headers: { cookie: devCookie },
  })
  assert.equal(crossTeam.statusCode, 200)
  assert.equal(crossTeam.json().success, false)
  assert.equal(crossTeam.json().code, 'FORBIDDEN')

  // 平台管理员重置用户密码：普通成员调用被拒绝，root 重置后旧会话失效且新密码可登录。
  const nonRootReset = await app.inject({
    method: 'POST',
    url: '/api/v1/platform/users/reset-password',
    payload: { email: devEmail, newPassword: 'root-reset-789' },
    headers: { cookie: adminCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(nonRootReset.statusCode, 200)
  assert.equal(nonRootReset.json().success, false)
  assert.equal(nonRootReset.json().code, 'FORBIDDEN')

  const rootReset = await app.inject({
    method: 'POST',
    url: '/api/v1/platform/users/reset-password',
    payload: { email: devEmail.toUpperCase(), newPassword: 'root-reset-789' },
    headers: { cookie: rootCookie, origin: config.APP_ORIGIN },
  })
  assert.equal(rootReset.statusCode, 200, rootReset.body)
  assert.equal(rootReset.json().success, true)
  assert.equal(rootReset.json().data.email, devEmail)
  assert.ok(rootReset.json().data.revokedSessionCount >= 1)

  const staleSession = await app.inject({
    method: 'GET',
    url: '/api/v1/me/teams',
    headers: { cookie: devCookie },
  })
  assert.equal(staleSession.statusCode, 200)
  assert.equal(staleSession.json().code, 'UNAUTHENTICATED')

  const loginAfterRootReset = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in/email',
    payload: { email: devEmail, password: 'root-reset-789' },
    headers: { origin: config.APP_ORIGIN },
  })
  assert.equal(loginAfterRootReset.statusCode, 200, loginAfterRootReset.body)
  assert.equal(loginAfterRootReset.json().user.email, devEmail)
})
