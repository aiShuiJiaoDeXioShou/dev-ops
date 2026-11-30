import type { ApiSuccessData } from '@dev-ops/api-client'
import { expect, test } from '@playwright/test'
import { VISUAL_IDS } from './fixtures'
import { installApiMocks } from './mock-api'

function success(data: unknown) {
  return { success: true, code: 'OK', message: 'OK', requestId: 'collaboration-loading', data }
}

test('[desktop] [mobile] 协作首屏按会话分栏加载，等待记录时保留已就绪的输入区', async ({ page }, testInfo) => {
  await installApiMocks(page)
  const { teamId, userId } = VISUAL_IDS
  const stamp = '2026-11-17T08:00:00.000Z'
  const room: ApiSuccessData<'/api/v1/bot-chats/{chatId}', 'get'> = {
    id: 'da55aa00-0000-4000-8000-000000000061',
    teamId,
    name: '验收助理',
    kind: 'dm',
    instructions: '',
    botId: 'da55aa00-0000-4000-8000-000000000062',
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
    members: [{ memberId: userId, memberKind: 'user', name: '当前成员', avatar: null, joinedAt: stamp }],
  }

  const auth = Promise.withResolvers<void>()
  const teams = Promise.withResolvers<void>()
  const list = Promise.withResolvers<void>()
  const detail = Promise.withResolvers<void>()
  const rows = Promise.withResolvers<void>()
  const roomPath = `**/api/v1/bot-chats/${room.id}`
  await page.route('**/api/v1/auth/get-session', async (route) => {
    await auth.promise
    await route.fallback()
  })
  await page.route('**/api/v1/me/teams', async (route) => {
    await teams.promise
    await route.fallback()
  })
  await page.route(`**/api/v1/teams/${teamId}/bot-chats*`, async (route) => {
    await list.promise
    await route.fulfill({
      json: success({
        items: [
          {
            id: room.id,
            teamId,
            kind: 'dm',
            name: room.name,
            botId: room.botId,
            botName: room.name,
            botAvatarKey: null,
            botResponsibility: null,
            botAvailability: 'available',
            generation: 1,
            preview: '',
            lastRowAt: stamp,
            archivedAt: null,
            pendingApprovalCount: 0,
            activeRunCount: 0,
            memberCount: 2,
            createdAt: stamp,
          },
        ],
        totalPendingApprovals: 0,
      }),
    })
  })
  await page.route(roomPath, async (route) => {
    await detail.promise
    await route.fulfill({ json: success(room) })
  })
  await page.route(`${roomPath}/rows*`, async (route) => {
    await rows.promise
    await route.fulfill({ json: success({ items: [], hasMore: false, latestUpdatedSeq: 0 }) })
  })

  const isMobile = testInfo.project.name === 'mobile'
  await page.goto('/collaboration')
  await expect(page.getByRole('status', { name: '会话消息加载中' })).toBeVisible()

  auth.resolve()
  teams.resolve()
  await expect(page.getByRole('heading', { name: '协作', exact: true })).toBeAttached({ timeout: 15_000 })
  const openList = page.getByRole('button', { name: '打开会话列表' })
  if (isMobile) await openList.click()
  const sidebar = page.getByRole('complementary', { name: '会话列表' })
  await expect(sidebar.getByRole('status', { name: '会话列表加载中' })).toBeVisible()
  if (isMobile) {
    await page.keyboard.press('Escape')
    await expect(openList).toBeFocused()
  }

  list.resolve()
  await expect(page).toHaveURL(new RegExp(`/collaboration/${room.id}$`))
  detail.resolve()
  const input = page.getByRole('textbox', { name: '协作消息' })
  const loading = page.getByRole('status', { name: '会话消息加载中' })
  await expect(input).toBeVisible()
  await expect(loading).toBeVisible()

  const before = await input.boundingBox()
  rows.resolve()
  await expect(loading).toHaveCount(0)
  await expect(input).toBeVisible()
  expect(await input.boundingBox()).toEqual(before)
})
