import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import { eq } from 'drizzle-orm'
import { createBotWorker } from '../../src/bootstrap/create-bot-worker.ts'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { botRun } from '../../src/modules/bots/bots.tables.ts'
import { createBotTestDatabase } from '../support/bot-database.ts'
import { seedBotWorkflowFixture } from '../support/bot-workflow-fixtures.ts'

async function waitRunTerminal(
  read: () => Promise<string | undefined>,
  expected: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let latest: string | undefined
  while (Date.now() < deadline) {
    latest = await read()
    if (latest === expected) return
    await delay(80)
  }
  assert.fail(`运行状态未在期限内达到 ${expected}，当前为 ${latest ?? '未知'}`)
}

test('团队上下文、运行用量统计与月度预算限流在真实数据库中闭环', { timeout: 60_000 }, async (t) => {
  const { db, config: base, cleanup } = await createBotTestDatabase(t)
  const config = {
    ...base,
    GIT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 15).toString('base64'),
  }
  const app = createHttpApp(config)
  cleanup.push(() => app.close())
  const { teamPath, chatPath, botId, adminUser, viewerUser, get, post } = await seedBotWorkflowFixture(app)

  // 1. 团队上下文权限、大小限制与乐观锁校验
  const contextPath = `${teamPath}/bot-context`
  assert.equal((await get(contextPath, viewerUser)).data.version, 0)
  assert.equal((await post(contextPath, { content: '无权限', version: 0 })).code, 'FORBIDDEN')
  assert.equal(
    (await post(contextPath, { content: '汉'.repeat(7000), version: 0 }, adminUser)).code,
    'BOT_CONTEXT_TOO_LARGE',
  )
  assert.equal((await post(contextPath, { content: '团队约定保留发布记录', version: 0 }, adminUser)).code, 'OK')
  assert.equal((await post(contextPath, { content: '过期版本', version: 0 }, adminUser)).code, 'VERSION_CONFLICT')

  // 2. 启动 Worker 并注入确定性 fauxProvider，核验团队上下文注入与用量累计
  const seenSystemPrompts: string[] = []
  const faux = fauxProvider({
    provider: 'fixture',
    models: [
      {
        id: 'fixture-chat',
        name: '测试对话模型',
        contextWindow: 8192,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    tokensPerSecond: 100_000,
  })
  faux.setResponses([
    (ctx) => {
      const systemText = ctx.messages
        .filter((message) => message.role === 'system')
        .map((message) =>
          typeof message.content === 'string' ? message.content : message.content.map((part) => part.text).join('\n'),
        )
        .join('\n')
      if (systemText) seenSystemPrompts.push(systemText)
      return fauxAssistantMessage('已收到团队约定并完成核对。')
    },
    () => fauxAssistantMessage('预算释放后再次回复。'),
  ])
  const worker = createBotWorker(config, () => {}, {
    catalog: [],
    createModels: () => {
      const models = createModels()
      models.setProvider(faux.provider)
      return models
    },
  })
  cleanup.push(() => worker.close())

  const sent1 = await post(`${chatPath}/messages`, {
    text: '以后发布前请提示我检查发布清单',
    clientRequestId: randomUUID(),
  })
  assert.equal(sent1.code, 'OK', sent1.message)
  const runId1 = String(sent1.data.enqueuedRunIds[0])

  await worker.pollOnce()
  await waitRunTerminal(async () => {
    const [row] = await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runId1))
    return row?.status
  }, 'succeeded')

  assert.equal(seenSystemPrompts.length, 1)
  assert.match(seenSystemPrompts[0] ?? '', /团队约定保留发布记录/u)

  const usagePath = `${teamPath}/bot-usage`
  const usage1 = await get(usagePath, viewerUser)
  assert.equal(usage1.code, 'OK')
  assert.equal(usage1.data.byBot.length, 1)
  assert.ok(Number(usage1.data.total.outputTokens) > 0)

  // 3. 管理员将月度预算设为 0 后阻止新的发送请求，取消限额后恢复可用
  const budgetPath = `${teamPath}/bot-budget`
  assert.equal((await post(budgetPath, { monthlyLimitUsd: '0' })).code, 'FORBIDDEN')
  assert.equal((await post(budgetPath, { monthlyLimitUsd: '0' }, adminUser)).code, 'OK')

  const rejected = await post(`${chatPath}/messages`, {
    text: '预算用尽后不应启动',
    clientRequestId: randomUUID(),
  })
  assert.equal(rejected.code, 'BOT_BUDGET_EXHAUSTED')

  assert.equal((await post(budgetPath, { monthlyLimitUsd: null }, adminUser)).code, 'OK')
  const sent2 = await post(`${chatPath}/messages`, {
    text: '预算恢复后的请求',
    clientRequestId: randomUUID(),
  })
  assert.equal(sent2.code, 'OK', sent2.message)
  const runId2 = String(sent2.data.enqueuedRunIds[0])
  await worker.pollOnce()
  await waitRunTerminal(async () => {
    const [row] = await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runId2))
    return row?.status
  }, 'succeeded')

  // 确认旧的 /memories/consolidate 路由已下线
  const gone = await post(`/bots/${botId}/memories/consolidate`, {}, adminUser)
  assert.equal(gone.code, 'NOT_FOUND')
})
