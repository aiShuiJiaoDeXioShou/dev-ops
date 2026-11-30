import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createHttpApp } from '../../src/bootstrap/create-http-app.ts'
import { createBotTestDatabase } from '../support/bot-database.ts'
import { seedBotWorkflowFixture } from '../support/bot-workflow-fixtures.ts'

test('用户发送含凭据样式的聊天消息在落库前自动脱敏', async (t) => {
  const { config, cleanup } = await createBotTestDatabase(t)
  const app = createHttpApp({ ...config, GIT_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 67).toString('base64') })
  cleanup.push(() => app.close())
  const { chatPath, get, post } = await seedBotWorkflowFixture(app)
  const secretValue = `ghp_${'testfixturevalue123456'.repeat(2)}`
  const send = await post(`${chatPath}/messages`, {
    text: `用户输入 ${secretValue}`,
    clientRequestId: randomUUID(),
  })
  assert.equal(send.code, 'OK', send.message)
  assert.match(String(send.data.row.body.text), /疑似凭据/u)
  assert.equal(JSON.stringify(send.data).includes(secretValue), false)

  const rows = await get(`${chatPath}/rows`)
  assert.equal(rows.code, 'OK', rows.message)
  assert.equal(rows.data.items.length, 1)
  assert.equal(JSON.stringify(rows.data).includes(secretValue), false)
})
