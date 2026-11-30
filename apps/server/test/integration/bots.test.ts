import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { and, eq } from 'drizzle-orm'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { claimBotRun, enqueueBotRun, heartbeatBotRunLease } from '../../src/modules/bots/bots.run-queue.repository.ts'
import { requireRunnableBot } from '../../src/modules/bots/bots.service.ts'
import { botChat } from '../../src/modules/bots/bots.chat.tables.ts'
import { botModelCatalog, botModelConnection, botRun } from '../../src/modules/bots/bots.tables.ts'
import { credential } from '../../src/modules/configuration/configuration.tables.ts'
import { teamMember } from '../../src/modules/identity/identity.tables.ts'
import { ApiError } from '../../src/platform/http/errors.ts'
import { createBotTestDatabase } from '../support/bot-database.ts'
import { seedKnowledgeFixture } from '../support/knowledge-fixtures.ts'

test('Bot 配置满足团队、能力域、审批模式和软删除约束，停用与删除均释放运行并保持隔离', async (t) => {
  const { db, config, cleanup } = await createBotTestDatabase(t)
  const app = createHttpApp(config)
  cleanup.push(() => app.close())
  const { adminUser, devUser, viewerUser, otherUser, teamId } = await seedKnowledgeFixture(app)
  const list = `/api/v1/teams/${teamId}/bots`
  const input = {
    name: '项目助理',
    responsibility: '整理研发任务',
    ownerUserId: viewerUser.userId,
    thinkingLevel: 'high',
    approvalMode: 'ask',
    enabledDomains: ['projects', 'requirements', 'bugs'],
  }

  async function post(url: string, user: { cookie: string }, payload: object) {
    const response = await app.inject({
      method: 'POST',
      url,
      payload,
      headers: { cookie: user.cookie, 'idempotency-key': randomUUID() },
    })
    assert.equal(response.statusCode, 200)
    return response.json()
  }

  assert.equal((await post(list, viewerUser, input)).code, 'FORBIDDEN')
  assert.equal((await post(list, devUser, { ...input, ownerUserId: otherUser.userId })).code, 'VALIDATION_ERROR')

  const created = await post(list, devUser, input)
  assert.equal(created.code, 'OK', created.message)
  assert.equal(created.data.availability, 'model_unbound')
  assert.equal(created.data.thinkingLevel, 'high')
  assert.equal(created.data.approvalMode, 'ask')
  assert.deepEqual(created.data.enabledDomains, ['projects', 'requirements', 'bugs'])

  const botId = String(created.data.id)
  const detail = `/api/v1/bots/${botId}`
  assert.equal((await app.inject({ url: detail, headers: { cookie: otherUser.cookie } })).json().code, 'BOT_NOT_FOUND')
  assert.equal((await app.inject({ url: detail, headers: { cookie: viewerUser.cookie } })).json().data.id, botId)
  const found = await app.inject({
    url: `${list}?query=${encodeURIComponent('助理')}&ownerUserId=${viewerUser.userId}`,
    headers: { cookie: viewerUser.cookie },
  })
  assert.equal(found.json().data.items.length, 1)

  assert.equal((await post(`${detail}/update`, viewerUser, { ...input, configVersion: 1 })).code, 'FORBIDDEN')
  const edited = await post(`${detail}/update`, devUser, {
    ...input,
    configVersion: 1,
    responsibility: '整理验收结果',
    approvalMode: 'never',
    thinkingLevel: 'low',
    enabledDomains: ['projects', 'pipeline'],
  })
  assert.equal(edited.code, 'OK', edited.message)
  assert.equal(edited.data.responsibility, '整理验收结果')
  assert.equal(edited.data.approvalMode, 'never')
  assert.equal(edited.data.thinkingLevel, 'low')
  assert.deepEqual(edited.data.enabledDomains, ['projects', 'pipeline'])
  assert.equal((await post(`${detail}/update`, devUser, { ...input, configVersion: 1 })).code, 'VERSION_CONFLICT')

  await db
    .update(teamMember)
    .set({ status: 'disabled' })
    .where(and(eq(teamMember.team_id, teamId), eq(teamMember.user_id, viewerUser.userId)))
  assert.equal((await post(`${detail}/update`, devUser, { ...input, configVersion: 2 })).code, 'VALIDATION_ERROR')

  const keyId = randomUUID()
  await db.insert(credential).values({
    id: keyId,
    team_id: teamId,
    name: '测试密钥',
    kind: 'model_api_key',
    status: 'active',
    created_by_user_id: adminUser.userId,
  })
  const [connection] = await db
    .insert(botModelConnection)
    .values({
      team_id: teamId,
      name: '测试连接',
      provider_id: 'fixture',
      auth_type: 'api_key',
      credential_id: keyId,
      status: 'active',
    })
    .returning()
  assert.ok(connection)
  await db.insert(botModelCatalog).values({
    provider_id: 'fixture',
    model_id: 'fixture-chat',
    display_name: '夹具模型',
    auth_types: ['api_key'],
    reported_at: new Date(),
  })

  const initialBinding = { connectionId: connection.id, modelId: 'fixture-chat' }
  const createWithModel = { ...input, name: '带模型的助理', ownerUserId: adminUser.userId }
  assert.equal((await post(list, devUser, { ...createWithModel, modelBinding: initialBinding })).code, 'FORBIDDEN')
  assert.equal(
    (await post(list, adminUser, { ...createWithModel, modelBinding: { ...initialBinding, modelId: 'missing' } })).code,
    'BOT_MODEL_NOT_IN_CATALOG',
  )
  const initiallyBound = await post(list, adminUser, { ...createWithModel, modelBinding: initialBinding })
  assert.equal(initiallyBound.code, 'OK', initiallyBound.message)
  assert.equal(initiallyBound.data.availability, 'available')

  const binding = { configVersion: 2, connectionId: connection.id, modelId: 'fixture-chat' }
  assert.equal((await post(`${detail}/bind-model`, devUser, binding)).code, 'FORBIDDEN')
  const bound = await post(`${detail}/bind-model`, adminUser, binding)
  assert.equal(bound.code, 'OK', bound.message)
  assert.equal(bound.data.availability, 'available')
  assert.equal(JSON.stringify(bound).includes(connection.credential_id ?? 'broken'), false)

  // 停用 Bot 应请求停止运行中任务并取消排队任务
  const [chat] = await db
    .insert(botChat)
    .values({
      team_id: teamId,
      kind: 'dm',
      name: '项目助理',
      bot_id: botId,
      owner_user_id: devUser.userId,
      created_by: devUser.userId,
    })
    .returning()
  assert.ok(chat)

  const [current, queued] = await db.transaction(async (tx) => [
    await enqueueBotRun(tx, {
      teamId,
      chatId: chat.id,
      botId,
      triggerUserId: devUser.userId,
    }),
    await enqueueBotRun(tx, {
      teamId,
      chatId: chat.id,
      botId,
      triggerUserId: devUser.userId,
    }),
  ])
  const leased = await claimBotRun(db, 'test-worker', { global: 1, perTeam: 1, ttlSeconds: 30 })
  assert.equal(leased?.id, current.id)
  const disabled = await post(`${detail}/disable`, devUser, { configVersion: 3 })
  assert.equal(disabled.data.availability, 'disabled')
  assert.deepEqual(await heartbeatBotRunLease(db, { id: current.id, owner: 'test-worker', epoch: 1 }, 30), {
    alive: true,
    stopRequested: true,
  })
  const [stopped] = await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, queued.id))
  assert.equal(stopped?.status, 'stopped')
  await assert.rejects(
    db.transaction((tx) => requireRunnableBot(tx, teamId, botId)),
    (error) => error instanceof ApiError && error.code === 'BOT_UNAVAILABLE',
  )

  // 软删除 Bot 后从列表与详情消失，并立即释放同名约束
  assert.equal((await post(`${detail}/remove`, devUser, { configVersion: 1 })).code, 'VERSION_CONFLICT')
  const removed = await post(`${detail}/remove`, devUser, { configVersion: disabled.data.configVersion })
  assert.equal(removed.code, 'OK', removed.message)
  assert.equal(removed.data.removed, true)
  assert.equal((await app.inject({ url: detail, headers: { cookie: devUser.cookie } })).json().code, 'BOT_NOT_FOUND')

  const recreated = await post(list, devUser, { ...input, ownerUserId: devUser.userId })
  assert.equal(recreated.code, 'OK', recreated.message)
  assert.notEqual(recreated.data.id, botId)
})
