import { expect, test } from '@playwright/test'
import type { ApiSuccessData } from '@dev-ops/api-client'
import { apiFixtures, VISUAL_IDS } from './fixtures'
import { installApiMocks } from './mock-api'

type BotView = ApiSuccessData<'/api/v1/bots/{botId}', 'get'>
type ChatDetail = ApiSuccessData<'/api/v1/bot-chats/{chatId}', 'get'>

function success(data: unknown) {
  return { success: true, code: 'OK', message: 'OK', requestId: 'bot-visual-test', data }
}

test('[desktop] [mobile] 智能体目录创建、打开私聊、详情、停用与删除入口', async ({ page }, testInfo) => {
  await installApiMocks(page)
  const { teamId, userId } = VISUAL_IDS
  const fixtureId = 'da55aa00-0000-4000-8000-000000000011'
  const connectionId = 'da55aa00-0000-4000-8000-000000000013'
  const modelId = 'deepseek-flash'
  const fixture: BotView = {
    id: fixtureId,
    teamId,
    name: '验收助理',
    responsibility: '对照验收条件检查交付结果',
    instructions: '简要列出证据与待处理问题',
    ownerName: '负责人',
    ownerUserId: userId,
    avatarKey: null,
    configVersion: 1,
    status: 'enabled',
    availability: 'available',
    thinkingLevel: 'medium',
    approvalMode: 'ask',
    enabledDomains: ['projects', 'requirements', 'bugs', 'code', 'pipeline', 'delivery', 'knowledge'],
    connectionName: '团队 DeepSeek',
    modelConnectionId: connectionId,
    modelId,
    skillIds: [],
    updatedAt: '2026-11-17T08:00:00.000Z',
    lastActiveAt: null,
  }
  const chat: ChatDetail = {
    id: 'da55aa00-0000-4000-8000-000000000012',
    teamId,
    kind: 'dm',
    name: fixture.name,
    instructions: '',
    botId: fixture.id,
    ownerUserId: userId,
    generation: 1,
    lastRowAt: fixture.updatedAt,
    archivedAt: null,
    createdAt: fixture.updatedAt,
    canWrite: true,
    canManageGroup: false,
    members: [
      {
        memberKind: 'bot',
        memberId: fixture.id,
        name: fixture.name,
        avatar: null,
        responsibility: fixture.responsibility,
        botAvailability: 'available',
        joinedAt: fixture.updatedAt,
      },
      { memberKind: 'user', memberId: userId, name: '负责人', avatar: null, joinedAt: fixture.updatedAt },
    ],
    activeRuns: [],
    pendingApprovalCount: 0,
    routineCount: 0,
    skillCandidates: [],
  }
  let exists = false
  let writes = 0
  let hasChat = false
  await page.route(`**/api/v1/teams/${teamId}/bot-model-connections`, (route) =>
    route.fulfill({
      json: success([
        {
          id: connectionId,
          providerId: 'deepseek',
          name: fixture.connectionName,
          authType: 'api_key',
          status: 'active',
          disabledReason: null,
          loginUserName: null,
          version: 1,
          updatedAt: fixture.updatedAt,
        },
      ]),
    }),
  )
  await page.route(`**/api/v1/teams/${teamId}/bot-model-catalog*`, (route) =>
    route.fulfill({
      json: success([
        { providerId: 'deepseek', modelId, displayName: 'DeepSeek Flash', authTypes: ['api_key'], contextWindow: 8192 },
      ]),
    }),
  )
  await page.route(`**/api/v1/teams/${teamId}/bot-chats/dm`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ botId: fixtureId })
    hasChat = true
    return route.fulfill({ json: success(chat) })
  })
  await page.route(`**/api/v1/teams/${teamId}/bot-chats*`, (route) => {
    const item = {
      id: chat.id,
      teamId,
      kind: 'dm',
      name: fixture.name,
      botId: fixtureId,
      botName: fixture.name,
      botAvatarKey: null,
      botResponsibility: fixture.responsibility,
      botAvailability: 'available',
      generation: 1,
      preview: '',
      lastRowAt: fixture.updatedAt,
      archivedAt: null,
      pendingApprovalCount: 0,
      activeRunCount: 0,
      memberCount: 2,
      createdAt: fixture.updatedAt,
    }
    return route.fulfill({ json: success({ items: hasChat ? [item] : [], totalPendingApprovals: 0 }) })
  })
  await page.route(`**/api/v1/bot-chats/${chat.id}`, (route) => route.fulfill({ json: success(chat) }))
  await page.route(`**/api/v1/bot-chats/${chat.id}/rows*`, (route) =>
    route.fulfill({ json: success({ items: [], hasMore: false, latestUpdatedSeq: 0 }) }),
  )
  await page.route(`**/api/v1/teams/${teamId}/members`, (route) =>
    route.fulfill({
      json: success([
        {
          userId,
          name: '负责人',
          email: 'fixture@example.test',
          role: 'admin',
          status: 'active',
          joinedAt: '2026-11-17T08:00:00.000Z',
        },
      ]),
    }),
  )
  await page.route(`**/api/v1/teams/${teamId}/bots*`, async (route) => {
    if (route.request().method() === 'POST') {
      exists = true
      writes++
      return route.fulfill({ json: success(fixture) })
    }
    const term = new URL(route.request().url()).searchParams.get('query')
    const items = exists && (!term || fixture.name.includes(term)) ? [fixture] : []
    return route.fulfill({ json: success({ items, nextCursor: null }) })
  })
  await page.route(`**/api/v1/bots/${fixtureId}`, (route) => route.fulfill({ json: success(fixture) }))
  await page.route(`**/api/v1/bots/${fixtureId}/disable`, (route) => {
    fixture.status = 'disabled'
    fixture.availability = 'disabled'
    fixture.configVersion = 2
    return route.fulfill({ json: success(fixture) })
  })

  await page.goto('/collaboration')
  await expect(page.getByRole('heading', { name: '还没有会话' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('link', { name: '查看智能体' }).click()
  await expect(page.getByRole('tab', { name: '全部智能体' })).toBeVisible()
  const create = page.getByRole('button', { name: '创建智能体' })
  await create.click()
  const form = page.getByRole('dialog', { name: '创建智能体' })
  await form.getByLabel('名称', { exact: true }).fill(fixture.name)
  await form.getByLabel('职责', { exact: true }).fill(fixture.responsibility)
  await form.getByLabel('模型连接').selectOption(connectionId)
  await form.getByLabel('默认模型').selectOption(modelId)
  await form.getByRole('button', { name: '创建智能体', exact: true }).click()
  await expect(page.getByRole('link', { name: `查看${fixture.name}详情` })).toBeVisible()
  expect(writes).toBe(1)

  await page.getByRole('link', { name: `查看${fixture.name}详情` }).click()
  await page.getByRole('button', { name: '打开私聊' }).click()
  await expect(page.getByRole('heading', { name: fixture.name })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('bot-direct-empty.png'), animations: 'disabled' })

  await page.goBack()
  const detail = page.getByRole('complementary', { name: '智能体详情' })
  await expect(detail).toBeVisible()
  await expect(detail.getByRole('button', { name: `删除智能体 ${fixture.name}` })).toBeVisible()
  await page.getByRole('button', { name: '停用智能体' }).click()
  const alert = page.getByRole('alertdialog')
  await expect(alert.getByRole('button', { name: '取消' })).toBeFocused()
  await alert.getByRole('button', { name: '确认停用' }).click()
  await expect(detail.getByText('已停用', { exact: true })).toBeVisible()

  const teams = apiFixtures['/api/v1/me/teams']
  if (teams && 'data' in teams && teams.data && 'teams' in teams.data && Array.isArray(teams.data.teams)) {
    await page.route('**/api/v1/me/teams', (route) =>
      route.fulfill({
        json: success({
          ...teams.data,
          teams: teams.data.teams.map((team) => ({ ...team, role: 'viewer' })),
        }),
      }),
    )
    await page.reload()
    await expect(page.getByRole('heading', { name: fixture.name })).toBeVisible()
    await expect(page.getByRole('button', { name: '编辑配置' })).toHaveCount(0)
  }
})
