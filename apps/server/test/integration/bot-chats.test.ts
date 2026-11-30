import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { createAttachmentStorageFixture } from '../support/attachment-storage.ts'
import { createBotTestDatabase } from '../support/bot-database.ts'
import { seedBotWorkflowFixture } from '../support/bot-workflow-fixtures.ts'

test('私聊唯一持久化与新上下文分割线、群聊全生命周期管理与会话附件鉴权', async (t) => {
  const { config, cleanup } = await createBotTestDatabase(t)
  const storageFixture = await createAttachmentStorageFixture()
  cleanup.push(() => storageFixture.cleanup())
  const app = createHttpApp({
    ...config,
    GIT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 31).toString('base64'),
    ATTACHMENT_STORAGE_DIR: storageFixture.rootDir,
  })
  cleanup.push(() => app.close())
  const { adminUser, devUser, viewerUser, otherUser, teamPath, botId, chatId, chatPath, connectionId, get, post } =
    await seedBotWorkflowFixture(app)

  // 1. 同一用户对同一 Bot 打开私聊始终复用同一会话，不存在重复私聊或分叉
  const dmAgain = await post(`${teamPath}/bot-chats/dm`, { botId })
  assert.equal(dmAgain.code, 'OK')
  assert.equal(dmAgain.data.id, chatId)
  assert.equal(dmAgain.data.kind, 'dm')
  assert.equal(dmAgain.data.generation, 1)

  // 其他成员不能读取该私聊
  assert.equal((await get(chatPath, adminUser)).code, 'BOT_CHAT_NOT_FOUND')
  assert.equal((await get(chatPath, otherUser)).code, 'BOT_CHAT_NOT_FOUND')

  // 2. 私聊不支持群聊修改、归档或软删除
  assert.equal((await post(`${chatPath}/update`, { name: '禁止改名' })).code, 'PRECONDITION_FAILED')
  assert.equal((await post(`${chatPath}/archive`, {})).code, 'PRECONDITION_FAILED')
  assert.equal((await post(`${chatPath}/remove`, {})).code, 'PRECONDITION_FAILED')

  // 3. 发送带附件的消息并校验下载鉴权
  const fileBytes = Buffer.from('cloud-grokbot-chat-attachment')
  const uploadRes = await app.inject({
    method: 'POST',
    url: `/api/v1/bot-chats/${chatId}/attachments`,
    payload: fileBytes,
    headers: {
      cookie: devUser.cookie,
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent('排查日志.txt'),
      'x-file-type': 'text/plain',
      'content-length': String(fileBytes.length),
    },
  })
  assert.equal(uploadRes.statusCode, 200, uploadRes.body)
  const uploadedId = String(uploadRes.json().data.attachment.id)

  const sent = await post(`${chatPath}/messages`, {
    text: '请看这个日志附件',
    attachmentIds: [uploadedId],
    clientRequestId: randomUUID(),
  })
  assert.equal(sent.code, 'OK', sent.message)
  assert.equal(sent.data.enqueuedRunIds.length, 1)
  const rowId = String(sent.data.row.id)
  assert.equal(sent.data.row.body.attachments.length, 1)

  const downloadOk = await app.inject({
    method: 'GET',
    url: `/api/v1/bot-chats/${chatId}/rows/${rowId}/attachments/${uploadedId}/download`,
    headers: { cookie: devUser.cookie },
  })
  assert.equal(downloadOk.statusCode, 200)
  assert.deepEqual(downloadOk.rawPayload, fileBytes)

  const downloadDenied = await app.inject({
    method: 'GET',
    url: `/api/v1/bot-chats/${chatId}/rows/${rowId}/attachments/${uploadedId}/download`,
    headers: { cookie: adminUser.cookie },
  })
  assert.equal(downloadDenied.statusCode, 200)
  assert.equal(downloadDenied.json().code, 'BOT_CHAT_NOT_FOUND')

  // 4. 开启新上下文：递增 generation 并插入 divider 行，原历史行仍可通过 rows 查询
  const nextCtx = await post(`${chatPath}/new-context`, {})
  assert.equal(nextCtx.code, 'OK', nextCtx.message)
  assert.equal(nextCtx.data.generation, 2)
  assert.equal(nextCtx.data.dividerRow.kind, 'divider')
  const rows = await get(`${chatPath}/rows`)
  assert.equal(rows.code, 'OK')
  assert.deepEqual(
    rows.data.items.map((r: { kind: string }) => r.kind),
    ['user_message', 'divider'],
  )

  // 5. 群聊创建、更新、成员增删、@ 路由、归档/恢复与软删除
  const secondBotRes = await post(
    `${teamPath}/bots`,
    {
      name: '测试专员',
      responsibility: '跟进缺陷回归',
      ownerUserId: adminUser.userId,
      modelBinding: { connectionId, modelId: 'fixture-chat' },
    },
    adminUser,
  )
  assert.equal(secondBotRes.code, 'OK', secondBotRes.message)
  const secondBotId = String(secondBotRes.data.id)

  const groupRes = await post(`${teamPath}/bot-chats/group`, {
    name: '发布协同群',
    instructions: '同步缺陷与流水线状态',
    botIds: [botId, secondBotId],
    defaultBotId: botId,
    memberUserIds: [viewerUser.userId],
  })
  assert.equal(groupRes.code, 'OK', groupRes.message)
  const groupId = String(groupRes.data.id)
  const groupPath = `/bot-chats/${groupId}`

  // 浏览者可见群聊但不可发送消息或修改设置
  assert.equal((await get(groupPath, viewerUser)).data.canWrite, false)
  assert.equal((await post(`${groupPath}/messages`, { text: '浏览者尝试发言' }, viewerUser)).code, 'FORBIDDEN')

  // 显式 @ 第二位 Bot 时只路由给该 Bot
  const mentioned = await post(`${groupPath}/messages`, {
    text: '@测试专员 请核对回归列表',
    mentionBotIds: [secondBotId],
    clientRequestId: randomUUID(),
  })
  assert.equal(mentioned.code, 'OK', mentioned.message)
  assert.equal(mentioned.data.enqueuedRunIds.length, 1)

  // 更新群名、协作说明和添加/移出成员
  const updatedGroup = await post(`${groupPath}/update`, {
    name: '发布协同群（已改名）',
    instructions: '更新后的协作规则',
    defaultBotId: secondBotId,
  })
  assert.equal(updatedGroup.code, 'OK', updatedGroup.message)
  assert.equal(updatedGroup.data.name, '发布协同群（已改名）')
  assert.equal(updatedGroup.data.botId, secondBotId)

  const addedMember = await post(`${groupPath}/members/add`, {
    memberKind: 'user',
    memberId: adminUser.userId,
  })
  assert.equal(addedMember.code, 'OK', addedMember.message)
  assert.equal(
    addedMember.data.members.some((m: { memberId: string }) => m.memberId === adminUser.userId),
    true,
  )

  const removedMember = await post(`${groupPath}/members/remove`, {
    memberKind: 'user',
    memberId: viewerUser.userId,
  })
  assert.equal(removedMember.code, 'OK', removedMember.message)
  assert.equal((await get(groupPath, viewerUser)).code, 'BOT_CHAT_NOT_FOUND')

  // 归档后默认列表隐藏，带 includeArchived 可见，归档态禁止发送消息；取消归档后恢复
  assert.equal((await post(`${groupPath}/archive`, {})).code, 'OK')
  assert.equal((await post(`${groupPath}/messages`, { text: '归档后不可发' })).code, 'PRECONDITION_FAILED')
  const activeList = await get(`${teamPath}/bot-chats`)
  assert.equal(
    activeList.data.items.some((item: { id: string }) => item.id === groupId),
    false,
  )
  const allList = await get(`${teamPath}/bot-chats?includeArchived=true`)
  assert.equal(
    allList.data.items.some((item: { id: string }) => item.id === groupId),
    true,
  )
  assert.equal((await post(`${groupPath}/unarchive`, {})).code, 'OK')

  // 软删除群聊
  const removedGroup = await post(`${groupPath}/remove`, {})
  assert.equal(removedGroup.code, 'OK')
  assert.equal(removedGroup.data.removed, true)
  assert.equal((await get(groupPath)).code, 'BOT_CHAT_NOT_FOUND')

  // SSE 路由鉴权：未登录或非团队成员被拒绝
  const sseUnauth = await app.inject({ method: 'GET', url: `/api/v1${teamPath}/bot-stream` })
  assert.equal(sseUnauth.statusCode, 200)
  assert.equal(sseUnauth.json().code, 'UNAUTHENTICATED')
  const sseForbidden = await app.inject({
    method: 'GET',
    url: `/api/v1${teamPath}/bot-stream`,
    headers: { cookie: otherUser.cookie },
  })
  assert.equal(sseForbidden.statusCode, 200)
  assert.equal(sseForbidden.json().code, 'FORBIDDEN')
})
