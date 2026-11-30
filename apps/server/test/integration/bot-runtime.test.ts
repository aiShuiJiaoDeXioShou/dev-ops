import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createModels, fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall } from '@earendil-works/pi-ai'
import { and, eq } from 'drizzle-orm'
import { createBotWorker } from '../../src/bootstrap/create-bot-worker.ts'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { botApproval, botRoutine } from '../../src/modules/bots/bots.chat.tables.ts'
import { botRun } from '../../src/modules/bots/bots.tables.ts'
import { activity } from '../../src/modules/collaboration/collaboration.tables.ts'
import { createBotTestDatabase } from '../support/bot-database.ts'
import { seedBotWorkflowFixture } from '../support/bot-workflow-fixtures.ts'

async function waitFor<T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let latest: T
  while (Date.now() < deadline) {
    latest = await read()
    if (accept(latest)) return latest
    await delay(80)
  }
  assert.fail(`状态未在 ${timeoutMs}ms 内满足预期`)
}

test(
  '云端 GrokBot 完整运行时闭环：白名单工具、非阻塞审批、始终允许策略、隐藏子代理、事件自动化与群聊静默',
  { timeout: 90_000 },
  async (t) => {
    const { db, config: base, cleanup } = await createBotTestDatabase(t)
    const config = {
      ...base,
      GIT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString('base64'),
      BOT_GLOBAL_CONCURRENCY: 6,
      BOT_TEAM_CONCURRENCY: 6,
    }
    const app = createHttpApp(config)
    cleanup.push(() => app.close())
    const { teamId, teamPath, botId, chatId, chatPath, adminUser, devUser, get, post } =
      await seedBotWorkflowFixture(app)

    // 创建测试项目，供 Bot 白名单工具查询与新建需求
    const projectRes = await post(`${teamPath}/projects`, { name: '云端智能体核心项目' }, adminUser)
    assert.equal(projectRes.code, 'OK', projectRes.message)
    const projectId = String(projectRes.data.id)

    const faux = fauxProvider({
      provider: 'fixture',
      models: [
        {
          id: 'fixture-chat',
          name: '测试对话模型',
          reasoning: true,
          contextWindow: 16_384,
        },
      ],
      tokensPerSecond: 100_000,
    })

    const worker = createBotWorker(config, () => {}, {
      catalog: [],
      createModels: () => {
        const models = createModels()
        models.setProvider(faux.provider)
        return models
      },
    })
    cleanup.push(() => worker.close())

    // === 场景 1：只读白名单工具自动放行 + 写工具触发非阻塞审批卡 + 审批等待期间会话不阻塞 + 批准后写入 via_bot_id ===
    faux.setResponses([
      // Turn 1 (Run A): 先读项目列表
      fauxAssistantMessage([fauxThinking('查询团队项目'), fauxToolCall('devops_list_projects', {})], {
        stopReason: 'toolUse',
      }),
      // Turn 2 (Run A): 调用写工具创建需求 -> 挂起为 waiting_approval 并释放会话锁！
      fauxAssistantMessage(
        [
          fauxToolCall('devops_create_requirement', {
            projectId,
            title: 'Bot 创建的灰度需求',
            contentMarkdown: '由云端 GrokBot 白名单工具直接创建',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      // Turn 3 (Run B — 在 Run A 等待审批期间用户继续聊天！): 直接回复，证明完全非阻塞！
      fauxAssistantMessage('收到，我正在等你确认上面的建单审批，同时先回答你的新问题。'),
      // Turn 4 (Run A 恢复后): 收到需求创建结果并汇总回复
      fauxAssistantMessage('需求「Bot 创建的灰度需求」已成功创建并完成审计记录。'),
    ])

    const msgA = await post(`${chatPath}/messages`, {
      text: '先查一下项目，再帮我建一条灰度需求',
      clientRequestId: randomUUID(),
    })
    assert.equal(msgA.code, 'OK', msgA.message)
    const runAId = String(msgA.data.enqueuedRunIds[0])

    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runAId)))[0]?.status,
      (status) => status === 'waiting_approval',
    )

    // 验证已创建待审批记录和会话内的 approval_card 行
    const pendingApprovals = await get(`${teamPath}/bot-approvals?status=pending&chatId=${chatId}`)
    assert.equal(pendingApprovals.code, 'OK')
    assert.equal(pendingApprovals.data.items.length, 1)
    const approval1 = pendingApprovals.data.items[0]
    assert.equal(approval1.toolName, 'devops_create_requirement')

    // 在 Run A 挂起审批期间，发送新消息 Run B 必须立即被领取执行（非阻塞！）
    const msgB = await post(`${chatPath}/messages`, {
      text: '顺便问一下你现在在线吗？',
      clientRequestId: randomUUID(),
    })
    assert.equal(msgB.code, 'OK', msgB.message)
    const runBId = String(msgB.data.enqueuedRunIds[0])
    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runBId)))[0]?.status,
      (status) => status === 'succeeded',
    )

    // 批准 Run A 的审批卡（单次允许）并续跑完成
    const approved1 = await post(`/bot-approvals/${approval1.id}/decide`, {
      decision: 'approve',
      note: '确认建单',
    })
    assert.equal(approved1.code, 'OK', approved1.message)
    assert.equal(approved1.data.status, 'approved')

    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runAId)))[0]?.status,
      (status) => status === 'succeeded',
    )

    // 验证需求确实写入数据库，并且活动日志记录了 via_bot_id！
    const reqList = await get(`/projects/${projectId}/work-items?type=feature`)
    assert.equal(reqList.code, 'OK')
    assert.equal(reqList.data.items.length, 1)
    assert.equal(reqList.data.items[0].title, 'Bot 创建的灰度需求')

    const botActivities = await db
      .select({ viaBotId: activity.via_bot_id, action: activity.action })
      .from(activity)
      .where(and(eq(activity.team_id, teamId), eq(activity.via_bot_id, botId)))
    assert.ok(botActivities.length >= 1, '通过白名单工具写入平台资源时必须记录 via_bot_id')

    // === 场景 2：始终允许（always_allow）策略保存后，后续同类写工具免审批直通 ===
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('devops_create_requirement', {
            projectId,
            title: '第二次需求（测试始终允许）',
            contentMarkdown: '内容',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('第二条需求已创建。'),
      fauxAssistantMessage(
        [
          fauxToolCall('devops_create_requirement', {
            projectId,
            title: '第三次需求（自动放行）',
            contentMarkdown: '内容',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('第三条需求已自动创建完成。'),
    ])

    const msgC = await post(`${chatPath}/messages`, { text: '再建一条需求并记住允许', clientRequestId: randomUUID() })
    const runCId = String(msgC.data.enqueuedRunIds[0])
    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runCId)))[0]?.status,
      (status) => status === 'waiting_approval',
    )
    const approval2 = (await get(`${teamPath}/bot-approvals?status=pending&chatId=${chatId}`)).data.items[0]
    assert.ok(approval2)
    assert.equal((await post(`/bot-approvals/${approval2.id}/decide`, { decision: 'always_allow' })).code, 'OK')
    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runCId)))[0]?.status,
      (status) => status === 'succeeded',
    )

    const policies = await get(`/bots/${botId}/tool-policies`)
    assert.equal(
      policies.data.items.some((p: { toolName: string }) => p.toolName === 'devops_create_requirement'),
      true,
    )

    // 第三次调用同一写工具不再挂起审批，直接执行成功！
    const msgD = await post(`${chatPath}/messages`, { text: '直接建第三条需求', clientRequestId: randomUUID() })
    const runDId = String(msgD.data.enqueuedRunIds[0])
    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, runDId)))[0]?.status,
      (status) => status === 'succeeded',
    )
    assert.equal((await get(`/projects/${projectId}/work-items?type=feature`)).data.items.length, 3)

    // === 场景 3：隐藏子代理（spawn_subagent）后台执行并汇报状态卡，不产生新侧栏会话且禁止嵌套 ===
    const subagentToolNamesSeen: string[][] = []
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('spawn_subagent', {
            label: '排查需求列表',
            goal: '核对项目内需求数量并给出简报',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('已派发后台子任务「排查需求列表」，完成后会直接在本会话更新结果。'),
      (ctx) => {
        const declaredTools = ctx.messages
          .filter((message) => message.role === 'system')
          .flatMap((message) => message.toolsAdded ?? [])
          .map((tool) => tool.name)
        subagentToolNamesSeen.push(declaredTools)
        return fauxAssistantMessage('后台核查完成：当前项目共有 3 条需求。')
      },
    ])

    const chatsBeforeSub = (await get(`${teamPath}/bot-chats`)).data.items.length
    const msgSub = await post(`${chatPath}/messages`, { text: '后台帮我巡检需求', clientRequestId: randomUUID() })
    const parentRunId = String(msgSub.data.enqueuedRunIds[0])
    await worker.pollOnce()
    await waitFor(
      async () =>
        (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, parentRunId)))[0]?.status,
      (status) => status === 'succeeded',
    )
    // 领取并执行后台子代理运行
    await worker.pollOnce()
    const subRun = await waitFor(
      async () =>
        (
          await db
            .select()
            .from(botRun)
            .where(and(eq(botRun.parent_run_id, parentRunId), eq(botRun.run_mode, 'subagent')))
        )[0],
      (row) => row?.status === 'succeeded',
    )
    assert.ok(subRun)
    assert.equal(
      (await get(`${teamPath}/bot-chats`)).data.items.length,
      chatsBeforeSub,
      '隐藏子代理不得创建独立侧栏会话',
    )
    assert.equal(subagentToolNamesSeen.length, 1)
    assert.equal(subagentToolNamesSeen[0]?.includes('spawn_subagent'), false, '子代理不得再递归派发子代理')

    const rowsAfterSub = (await get(`${chatPath}/rows`)).data.items as Array<{
      kind: string
      body: Record<string, unknown>
    }>
    const subCard = rowsAfterSub.find((row) => row.kind === 'subagent_status')
    assert.ok(subCard)
    assert.equal(subCard.body.status, 'succeeded')
    assert.match(String(subCard.body.summary), /3 条需求/u)

    // === 场景 4：事件驱动自动化任务（bug.created）+ 定时到期调度 ===
    const eventRoutineRes = await post(`${teamPath}/bot-routines`, {
      botId,
      chatId,
      name: '新缺陷自动响应',
      prompt: '总结刚提交的 Bug 信息',
      triggerKind: 'event',
      eventType: 'bug.created',
      eventProjectId: projectId,
      executionMode: 'alongside',
      enabled: true,
    })
    assert.equal(eventRoutineRes.code, 'OK', eventRoutineRes.message)
    const eventRoutineId = String(eventRoutineRes.data.id)

    faux.setResponses([fauxAssistantMessage('收到新 Bug 事件，已初步分类并同步给负责人。')])
    const createdBug = await post(
      `/projects/${projectId}/work-items`,
      {
        type: 'bug',
        title: '支付回调超时',
        descriptionMarkdown: '现象：偶发 504\n预期：2 秒内返回',
      },
      devUser,
    )
    assert.equal(createdBug.code, 'OK', createdBug.message)

    await worker.pollOnce()
    await waitFor(
      async () =>
        (
          await db
            .select()
            .from(botRun)
            .where(and(eq(botRun.routine_id, eventRoutineId), eq(botRun.team_id, teamId)))
        )[0],
      (row) => row?.status === 'succeeded',
    )

    // Cron 定时任务：把 next_run_at 设为过去后验证 pollRoutinesOnce 触发执行
    const cronRoutineRes = await post(`${teamPath}/bot-routines`, {
      botId,
      chatId,
      name: '定时巡检',
      prompt: '输出每日巡检结论',
      triggerKind: 'cron',
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      executionMode: 'in_chat',
      enabled: true,
    })
    assert.equal(cronRoutineRes.code, 'OK', cronRoutineRes.message)
    const cronRoutineId = String(cronRoutineRes.data.id)
    await db
      .update(botRoutine)
      .set({ next_run_at: new Date(Date.now() - 60_000) })
      .where(eq(botRoutine.id, cronRoutineId))

    faux.setResponses([fauxAssistantMessage('今日定时巡检正常。')])
    await worker.pollRoutinesOnce()
    await waitFor(
      async () =>
        (
          await db
            .select()
            .from(botRun)
            .where(and(eq(botRun.routine_id, cronRoutineId), eq(botRun.team_id, teamId)))
        )[0],
      (row) => row?.status === 'succeeded',
    )

    // === 场景 5：群聊 stay_silent 静默工具 ===
    const groupRes = await post(`${teamPath}/bot-chats/group`, {
      name: '静默测试群',
      botIds: [botId],
      defaultBotId: botId,
    })
    assert.equal(groupRes.code, 'OK')
    const groupId = String(groupRes.data.id)
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('stay_silent', { reason: '成员闲聊无需插话' })], { stopReason: 'toolUse' }),
    ])
    const groupMsg = await post(`/bot-chats/${groupId}/messages`, {
      text: '大家中午吃啥',
      clientRequestId: randomUUID(),
    })
    const groupRunId = String(groupMsg.data.enqueuedRunIds[0])
    await worker.pollOnce()
    await waitFor(
      async () => (await db.select({ status: botRun.status }).from(botRun).where(eq(botRun.id, groupRunId)))[0]?.status,
      (status) => status === 'succeeded',
    )
    const groupRows = (await get(`/bot-chats/${groupId}/rows`)).data.items as Array<{ kind: string }>
    assert.equal(
      groupRows.some((row) => row.kind === 'assistant_message'),
      false,
      '调用 stay_silent 后不应发出助手消息刷屏',
    )

    // 确保所有审批均已终态（无残留 pending）
    const remainingPending = await db
      .select({ id: botApproval.id })
      .from(botApproval)
      .where(and(eq(botApproval.team_id, teamId), eq(botApproval.status, 'pending')))
    assert.equal(remainingPending.length, 0)
  },
)
