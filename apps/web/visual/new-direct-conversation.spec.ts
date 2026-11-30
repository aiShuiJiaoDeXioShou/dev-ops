import type { ApiSuccessData } from '@dev-ops/api-client'
import { expect, test } from '@playwright/test'
import { VISUAL_IDS } from './fixtures'
import { installApiMocks } from './mock-api'

function success(data: unknown) {
  return { success: true, code: 'OK', message: 'OK', requestId: 'new-direct-conversation', data }
}

test('[desktop] [mobile] 会话内打开私聊并复用唯一长期会话', async ({ page }, testInfo) => {
  await installApiMocks(page)
  const { teamId, userId } = VISUAL_IDS
  const stamp = '2026-11-19T08:00:00.000Z'
  const bot: ApiSuccessData<'/api/v1/bots/{botId}', 'get'> = {
    id: 'da55aa00-0000-4000-8000-000000000011',
    teamId,
    name: '小林',
    responsibility: '研发效能助手',
    instructions: '',
    avatarKey: 'prism',
    ownerUserId: userId,
    ownerName: '管理员',
    status: 'enabled',
    availability: 'available',
    thinkingLevel: 'medium',
    approvalMode: 'ask',
    enabledDomains: ['projects', 'requirements', 'bugs'],
    configVersion: 1,
    modelConnectionId: null,
    connectionName: null,
    modelId: 'deepseek-flash',
    updatedAt: stamp,
    lastActiveAt: null,
    skillIds: [],
  }
  const room: ApiSuccessData<'/api/v1/bot-chats/{chatId}', 'get'> = {
    id: 'da55aa00-0000-4000-8000-000000000012',
    teamId,
    name: bot.name,
    kind: 'dm',
    instructions: '',
    botId: bot.id,
    ownerUserId: userId,
    generation: 1,
    lastRowAt: stamp,
    archivedAt: null,
    createdAt: stamp,
    canWrite: true,
    canManageGroup: false,
    activeRuns: [],
    pendingApprovalCount: 0,
    routineCount: 0,
    skillCandidates: [],
    members: [
      {
        memberId: bot.id,
        name: bot.name,
        memberKind: 'bot',
        avatar: bot.avatarKey,
        responsibility: bot.responsibility,
        botAvailability: 'available',
        joinedAt: stamp,
      },
      { memberId: userId, name: '管理员', memberKind: 'user', avatar: null, joinedAt: stamp },
    ],
  }
  const roomUrl = `/collaboration/${room.id}`
  const teamPath = `**/api/v1/teams/${teamId}`
  let roomExists = false
  let opens = 0
  await page.route(`${teamPath}/bots*`, (route) => route.fulfill({ json: success({ items: [bot], nextCursor: null }) }))
  await page.route(`${teamPath}/bot-chats/dm`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ botId: bot.id })
    opens++
    roomExists = true
    return route.fulfill({ json: success(room) })
  })
  await page.route(`${teamPath}/bot-chats*`, (route) => {
    const preview = {
      id: room.id,
      teamId,
      kind: 'dm',
      name: bot.name,
      botId: bot.id,
      botName: bot.name,
      botAvatarKey: bot.avatarKey,
      botResponsibility: bot.responsibility,
      botAvailability: 'available',
      generation: 1,
      preview: '',
      lastRowAt: stamp,
      archivedAt: null,
      pendingApprovalCount: 0,
      activeRunCount: 0,
      memberCount: 2,
      createdAt: stamp,
    }
    return route.fulfill({ json: success({ items: roomExists ? [preview] : [], totalPendingApprovals: 0 }) })
  })
  await page.route(`**/api/v1/bot-chats/${room.id}`, (route) => route.fulfill({ json: success(room) }))
  await page.route(`**/api/v1/bot-chats/${room.id}/rows*`, (route) =>
    route.fulfill({ json: success({ items: [], hasMore: false, latestUpdatedSeq: 0 }) }),
  )

  await page.goto('/collaboration')
  await expect(page.getByRole('heading', { name: '还没有会话' })).toBeVisible()
  const isMobile = testInfo.project.name === 'mobile'
  const listToggle = page.getByRole('button', { name: '打开会话列表' })
  if (isMobile) await listToggle.click()
  const trigger = page.getByRole('button', { name: '新建会话' })
  await trigger.click()
  await page.getByRole('menuitem', { name: '私聊智能体' }).click()
  const picker = page.getByRole('dialog', { name: '新建私聊' })
  await expect(picker).toBeVisible()
  await picker.getByRole('button', { name: /小林/ }).click()
  await expect(page).toHaveURL(new RegExp(`${roomUrl}$`))
  await expect(page.getByRole('heading', { name: bot.name })).toBeVisible()
  expect(opens).toBe(1)
})
