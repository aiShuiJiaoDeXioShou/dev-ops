import type { ApiSuccessData } from '@dev-ops/api-client'
import { expect, test } from '@playwright/test'
import { VISUAL_IDS } from './fixtures'
import { installApiMocks } from './mock-api'

function success(data: unknown) {
  return { success: true, code: 'OK', message: 'OK', requestId: 'new-group-dialog', data }
}

test('[desktop] [mobile] 新建群聊弹窗选择智能体与成员并创建进入', async ({ page }, testInfo) => {
  await installApiMocks(page)
  const { teamId, userId } = VISUAL_IDS
  const stamp = '2026-11-19T08:00:00.000Z'
  const roomId = 'da55aa00-0000-4000-8000-000000000041'
  const yangId = 'da55aa00-0000-4000-8000-000000000042'
  const linId = 'da55aa00-0000-4000-8000-000000000043'
  const bots: ApiSuccessData<'/api/v1/bots/{botId}', 'get'>[] = [
    { id: yangId, name: '小杨', responsibility: '产品经理', avatarKey: 'prism' },
    { id: linId, name: '小林', responsibility: '研发效能助手', avatarKey: 'orbit' },
  ].map((bot) => ({
    ...bot,
    teamId,
    instructions: '',
    ownerUserId: userId,
    ownerName: '管理员',
    status: 'enabled' as const,
    availability: 'available' as const,
    thinkingLevel: 'medium' as const,
    approvalMode: 'ask' as const,
    enabledDomains: ['projects', 'requirements', 'bugs'] as const,
    configVersion: 1,
    modelConnectionId: null,
    connectionName: null,
    modelId: 'deepseek-flash',
    updatedAt: stamp,
    lastActiveAt: null,
    skillIds: [],
  }))
  const room: ApiSuccessData<'/api/v1/bot-chats/{chatId}', 'get'> = {
    id: roomId,
    teamId,
    name: '版本验收群',
    kind: 'group',
    instructions: '跟踪提测与回归',
    botId: linId,
    ownerUserId: userId,
    generation: 1,
    lastRowAt: stamp,
    archivedAt: null,
    createdAt: stamp,
    canWrite: true,
    canManageGroup: true,
    activeRuns: [],
    pendingApprovalCount: 0,
    routineCount: 0,
    skillCandidates: [],
    members: [
      { memberId: userId, name: '管理员', memberKind: 'user', avatar: null, joinedAt: stamp },
      ...bots.map((bot) => ({
        memberId: bot.id,
        name: bot.name,
        memberKind: 'bot' as const,
        avatar: bot.avatarKey,
        responsibility: bot.responsibility,
        botAvailability: 'available',
        joinedAt: stamp,
      })),
    ],
  }
  const teamPath = `**/api/v1/teams/${teamId}`
  await page.route(`${teamPath}/bots*`, (route) => route.fulfill({ json: success({ items: bots, nextCursor: null }) }))
  await page.route(`${teamPath}/bot-chats/group`, (route) => route.fulfill({ json: success(room) }))
  await page.route(`${teamPath}/bot-chats*`, (route) =>
    route.fulfill({ json: success({ items: [], totalPendingApprovals: 0 }) }),
  )
  await page.route(`**/api/v1/bot-chats/${roomId}`, (route) => route.fulfill({ json: success(room) }))
  await page.route(`**/api/v1/bot-chats/${roomId}/rows*`, (route) =>
    route.fulfill({ json: success({ items: [], hasMore: false, latestUpdatedSeq: 0 }) }),
  )

  await page.goto('/collaboration')
  const isMobile = testInfo.project.name === 'mobile'
  if (isMobile) await page.getByRole('button', { name: '打开会话列表' }).click()
  await page.getByRole('button', { name: '新建会话' }).click()
  await page.getByRole('menuitem', { name: '新建群聊' }).click()
  const dialog = page.getByRole('dialog', { name: '新建群聊' })
  await dialog.getByRole('textbox', { name: '群聊名称' }).fill(room.name)
  await dialog.getByRole('checkbox', { name: '小林' }).click()
  await dialog.getByRole('button', { name: '创建群聊' }).click()
  await expect(page).toHaveURL(new RegExp(`/collaboration/${roomId}$`))
  await expect(dialog).toBeHidden()
})
