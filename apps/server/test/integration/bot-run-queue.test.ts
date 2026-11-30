import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'
import {
  claimBotRun,
  enqueueBotRun,
  finishBotRun,
  heartbeatBotRunLease,
  pauseBotRunForApproval,
  reconcileExpiredBotRuns,
} from '../../src/modules/bots/bots.run-queue.repository.ts'
import { botRun } from '../../src/modules/bots/bots.tables.ts'
import { createDatabase } from '../../src/platform/database/client.ts'
import { createBotTestDatabase } from '../support/bot-database.ts'

const limits = { global: 2, perTeam: 1, ttlSeconds: 30 }

test('Bot 租约遵守全局/团队/单会话前台并发限制，waiting_approval 立即释放会话槽位，过期自动恢复上限两次', async (t) => {
  const { db, config, cleanup } = await createBotTestDatabase(t)
  const another = createDatabase(config, () => {})
  cleanup.push(another.close)
  const firstTeam = randomUUID()
  const firstChat = randomUUID()
  const fixtureBot = randomUUID()
  const user = randomUUID()

  function enqueue(teamId: string, chatId = randomUUID(), runMode: 'chat' | 'subagent' = 'chat', parentRunId?: string) {
    return db.transaction((tx) =>
      enqueueBotRun(tx, {
        teamId,
        chatId,
        botId: fixtureBot,
        triggerUserId: user,
        runMode,
        ...(runMode === 'subagent'
          ? { parentRunId: parentRunId ?? randomUUID(), subagentLabel: '后台子代理', subagentGoal: '并发验证' }
          : {}),
      }),
    )
  }

  const first = await enqueue(firstTeam, firstChat)
  const workers = Promise.all([claimBotRun(db, 'one', limits), claimBotRun(another.db, 'two', limits)])
  const claims = (await workers).filter((claim) => claim !== null)
  assert.equal(claims.length, 1)
  const [claimed] = claims
  assert.ok(claimed?.lease_owner)
  assert.equal(claimed.id, first.id)
  assert.equal(claimed.lease_epoch, 1)
  const lease = { id: first.id, owner: claimed.lease_owner, epoch: claimed.lease_epoch }

  assert.deepEqual(await heartbeatBotRunLease(db, lease, limits.ttlSeconds), { alive: true, stopRequested: false })
  assert.equal(
    await db.transaction((tx) => finishBotRun(tx, { ...lease, epoch: 0 }, { status: 'succeeded', turns: 1 })),
    null,
  )

  // 同一会话的前台 chat 运行串行排队，但子代理 subagent 允许并发
  const secondSameChat = await enqueue(firstTeam, firstChat, 'chat')
  const parallelSubagent = await enqueue(firstTeam, firstChat, 'subagent', first.id)
  const anotherTeam = await enqueue(randomUUID())
  assert.equal((await claimBotRun(another.db, 'three', limits))?.id, anotherTeam.id)
  assert.equal(await claimBotRun(db, 'four', limits), null)

  // 放宽团队并发后，子代理可立即领取，同会话第二条前台消息仍等待第一条完成或挂起审批
  const claimedSub = await claimBotRun(db, 'four', { ...limits, global: 4, perTeam: 3 })
  assert.equal(claimedSub?.id, parallelSubagent.id)
  assert.equal(await claimBotRun(db, 'five', { ...limits, global: 4, perTeam: 3 }), null)

  // 第一条挂起进入 waiting_approval 后，释放会话前台并发槽位，用户可继续发新消息并被领取
  const paused = await db.transaction((tx) =>
    pauseBotRunForApproval(tx, lease, { step: 'waiting' }, 1, { inputTokens: 1, outputTokens: 2 }),
  )
  assert.equal(paused, true)
  const unblocked = await claimBotRun(db, 'six', { ...limits, global: 4, perTeam: 3 })
  assert.equal(unblocked?.id, secondSameChat.id)

  // 过期租约恢复测试：最多自动重试 2 次，第 3 次过期转 failed
  const leaseTwo = { id: secondSameChat.id, owner: unblocked.lease_owner!, epoch: unblocked.lease_epoch }
  await db
    .update(botRun)
    .set({ lease_until: new Date(0) })
    .where(eq(botRun.id, secondSameChat.id))
  assert.equal((await heartbeatBotRunLease(db, leaseTwo, 30)).alive, true)
  await db
    .update(botRun)
    .set({ lease_until: new Date(0) })
    .where(eq(botRun.id, secondSameChat.id))
  const reconciled1 = await reconcileExpiredBotRuns(db, 2)
  assert.equal(reconciled1.requeuedRuns, 1)
  assert.equal(await db.transaction((tx) => finishBotRun(tx, leaseTwo, { status: 'succeeded', turns: 1 })), null)

  for (const attempt of [1, 2]) {
    const resumed = await claimBotRun(db, `resumed-${attempt}`, { ...limits, global: 6, perTeam: 6 })
    assert.equal(resumed?.id, secondSameChat.id)
    assert.equal(resumed.resume_count, attempt)
    assert.equal(resumed.lease_epoch, leaseTwo.epoch + attempt)
    await db
      .update(botRun)
      .set({ lease_until: new Date(0) })
      .where(eq(botRun.id, secondSameChat.id))
    await reconcileExpiredBotRuns(db, 2)
  }
  const [finished] = await db.select().from(botRun).where(eq(botRun.id, secondSameChat.id))
  assert.equal(finished?.status, 'failed')
  assert.equal(finished.failure_kind, 'execution_interrupted')
})
