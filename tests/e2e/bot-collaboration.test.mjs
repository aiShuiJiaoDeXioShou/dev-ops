import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '../../apps/server/node_modules/@earendil-works/pi-ai/dist/index.js'
import { createBotWorker } from '../../apps/server/dist/bootstrap/create-bot-worker.js'
import { createLocalHttpFixture } from './support/local-http.mjs'
import { runDevops } from './support/devops-cli.mjs'

async function waitFor(read, accept, ms = 30_000) {
  const deadline = Date.now() + ms
  let latest
  while (Date.now() < deadline) {
    latest = await read()
    if (accept(latest)) return latest
    await delay(120)
  }
  assert.fail(`业务状态未在期限内更新：${JSON.stringify(latest)}`)
}

function checked(response) {
  assert.equal(response.status, 200)
  assert.equal(response.body.success, true, response.body.message)
  return response.body.data
}

test(
  '真实 HTTP、PostgreSQL 与 CLI：云端 GrokBot 私聊、白名单工具、非阻塞审批、新上下文与软删除',
  { timeout: 120_000 },
  async (t) => {
    const fixture = await createLocalHttpFixture(t)
    if (!fixture) return
    const { address, cleanup, config, request, post, teamId, user } = fixture
    assert.ok(user?.id, 'HTTP 会话应返回团队管理员')
    const team = `/api/v1/teams/${teamId}`
    const fixtureProject = checked(await post(`${team}/projects`, { name: 'Bot 验收项目' }))

    const faux = fauxProvider({
      provider: 'fixture',
      models: [{ id: 'test-chat', name: '测试模型', contextWindow: 8192 }],
      tokensPerSecond: 100_000,
    })
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('devops_list_projects', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage(
        [
          fauxToolCall('devops_create_requirement', {
            projectId: fixtureProject.id,
            title: 'E2E 审批建单需求',
            contentMarkdown: '通过云端 GrokBot E2E 审批后创建',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('已为你完成需求创建与核对。'),
    ])

    const catalog = [
      {
        providerId: 'fixture',
        modelId: 'test-chat',
        displayName: '测试模型',
        authTypes: ['api_key'],
        contextWindow: 8192,
      },
    ]
    const logs = []
    const worker = createBotWorker(
      { ...config, APP_ORIGIN: address },
      (level, message, context) => logs.push({ level, message, context }),
      {
        catalog,
        createModels: () => {
          const models = createModels()
          models.setProvider(faux.provider)
          return models
        },
      },
    )
    cleanup.push(() => worker.close())
    await worker.start()

    const connection = checked(
      await post(`${team}/bot-model-connections`, {
        name: '验收模型连接',
        providerId: 'fixture',
        apiKey: 'fixture-only',
      }),
    )
    const bot = checked(
      await post(`${team}/bots`, {
        name: '小林',
        ownerUserId: user.id,
        responsibility: '按成员明确要求核对团队项目与需求',
        approvalMode: 'ask',
        thinkingLevel: 'medium',
        modelBinding: { connectionId: connection.id, modelId: 'test-chat' },
      }),
    )
    const { token } = checked(await post('/api/v1/me/tokens', { name: '协作 CLI 验收' }))
    const cli = { server: address, team: teamId, token }

    // 1. CLI 打开唯一长期私聊并发送消息
    const dm = await runDevops(cli, ['chat', 'dm', '--file', '-'], { botId: bot.id })
    assert.equal(dm.kind, 'dm')
    const dmAgain = await runDevops(cli, ['chat', 'dm', '--file', '-'], { botId: bot.id })
    assert.equal(dmAgain.id, dm.id, '同一成员对同一 Bot 应始终复用唯一私聊')

    const sent = await runDevops(cli, ['chat', 'send', dm.id, '--file', '-'], {
      text: '查一下项目并帮我建一条 E2E 审批建单需求',
      clientRequestId: randomUUID(),
    })
    assert.equal(sent.enqueuedRunIds.length, 1)

    // 2. 等待写工具触发待审批卡片，并通过 CLI 批准
    const pending = await waitFor(
      () => runDevops(cli, ['chat', 'approval', 'list', '--query-file', '-'], { status: 'pending', chatId: dm.id }),
      (res) => Array.isArray(res.items) && res.items.length === 1,
    )
    const approval = pending.items[0]
    assert.equal(approval.toolName, 'devops_create_requirement')

    const decided = await runDevops(cli, ['chat', 'approval', 'decide', approval.id, '--file', '-'], {
      decision: 'approve',
      note: 'CLI 确认执行',
    })
    assert.equal(decided.status, 'approved')

    // 3. 等待回复落库并核对平台需求已创建
    const rowsResult = await waitFor(
      () => runDevops(cli, ['chat', 'rows', dm.id]),
      (res) => res.items.some((r) => r.kind === 'assistant_message' && r.body.status === 'done'),
    )
    assert.ok(rowsResult.items.some((r) => r.kind === 'tool_call' && r.body.toolName === 'devops_list_projects'))
    assert.ok(rowsResult.items.some((r) => r.kind === 'approval_card' && r.body.status === 'approved'))
    assert.ok(rowsResult.items.some((r) => r.kind === 'assistant_message' && String(r.body.text).includes('需求创建')))

    const reqs = checked(await request(`/api/v1/projects/${fixtureProject.id}/work-items?type=feature`))
    assert.equal(reqs.items.length, 1)
    assert.equal(reqs.items[0].title, 'E2E 审批建单需求')

    // 4. 开启新上下文并验证 generation 递增与 divider 行
    const newCtx = await runDevops(cli, ['chat', 'new-context', dm.id])
    assert.equal(newCtx.generation, 2)
    assert.equal(newCtx.dividerRow.kind, 'divider')

    // 5. 软删除 Bot 后名称释放
    const removed = await runDevops(cli, ['bot', 'remove', bot.id, '--file', '-', '--yes'], {
      configVersion: bot.configVersion,
    })
    assert.equal(removed.removed, true)

    const serializedLogs = JSON.stringify(logs)
    assert.ok(!serializedLogs.includes('fixture-only'))
    assert.ok(!serializedLogs.includes('Bot 验收项目'))
  },
)
