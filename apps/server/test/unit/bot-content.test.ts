import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  containsCredential,
  hasChatCredential,
  redactChatContent,
  redactJsonSecrets,
} from '../../src/modules/bots/runtime/content.ts'

test('凭据识别与聊天内容脱敏覆盖常见 Token、私钥与连接串', () => {
  const secrets = [
    `sk-proj-${'a1b2c3d4e5'.repeat(3)}`,
    `ghp_${'A1b2C3d4E5'.repeat(3)}`,
    `devops_pat_${'secretvalue1234567890'}`,
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'postgresql://admin:super_secret_pw@127.0.0.1:5432/prod',
  ]
  for (const sample of secrets) {
    assert.equal(containsCredential(sample), true)
    assert.equal(hasChatCredential(sample), true)
    assert.equal(redactChatContent(`前缀 ${sample} 后缀`), '[内容含疑似凭据，已隐藏]')
  }

  assert.equal(containsCredential('正常的需求标题与排查说明'), false)
  assert.equal(redactChatContent('正常的需求标题与排查说明'), '正常的需求标题与排查说明')
})

test('redactJsonSecrets 递归脱敏敏感键名与内嵌凭据值', () => {
  const input = {
    projectId: 'proj-1',
    apiKey: 'plain-key',
    nested: {
      password: '123',
      note: `包含令牌 ghp_${'A1b2C3d4E5'.repeat(3)}`,
      safe: 'ok',
    },
    items: [`sk-${'fixture12345678901234567890'}`, 'normal'],
  }
  const result = redactJsonSecrets(input) as Record<string, unknown>
  assert.equal(result.projectId, 'proj-1')
  assert.equal(result.apiKey, '[已隐藏]')
  assert.deepEqual(result.nested, {
    password: '[已隐藏]',
    note: '[内容含疑似凭据，已隐藏]',
    safe: 'ok',
  })
  assert.deepEqual(result.items, ['[内容含疑似凭据，已隐藏]', 'normal'])
})
