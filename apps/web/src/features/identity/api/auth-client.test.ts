import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthRequestError, getSession, resetPassword, signInEmail } from './auth-client'

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(status === 204 ? null : JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('认证错误文案', () => {
  it('未授权来源不直接展示英文 Invalid origin', async () => {
    stubFetch(403, { message: 'Invalid origin' })
    await expect(signInEmail('user@example.test', 'password-123')).rejects.toMatchObject({
      message: '当前访问地址未获授权，请使用平台配置的访问地址。',
    })
  })

  it('401 使用统一安全文案，不泄露账号是否存在', async () => {
    stubFetch(401, { message: 'User not found' })
    await expect(signInEmail('user@example.test', 'password-123')).rejects.toBeInstanceOf(AuthRequestError)
    await expect(signInEmail('user@example.test', 'password-123')).rejects.toMatchObject({
      message: '邮箱或密码不正确。',
    })
  })

  it('中文业务原因保留并可直接展示', async () => {
    stubFetch(400, { message: '密码重置暂不可用，请联系平台管理员。' })
    await expect(signInEmail('user@example.test', 'password-123')).rejects.toMatchObject({
      message: '密码重置暂不可用，请联系平台管理员。',
    })
  })

  it('重置密码常见英文错误码和消息翻译为可读中文', async () => {
    stubFetch(400, { code: 'INVALID_TOKEN', message: 'Invalid token' })
    await expect(resetPassword('expired-token', 'NewPassword123')).rejects.toMatchObject({
      message: '重置链接无效或已过期，请重新申请。',
    })

    stubFetch(400, { code: 'PASSWORD_TOO_SHORT', message: 'Password too short' })
    await expect(resetPassword('valid-token', 'short')).rejects.toMatchObject({
      message: '新密码至少需要 8 个字符。',
    })

    stubFetch(403, { code: 'MISSING_OR_NULL_ORIGIN', message: 'Missing or null origin' })
    await expect(resetPassword('valid-token', 'NewPassword123')).rejects.toMatchObject({
      message: '当前访问地址未获授权，请使用平台配置的访问地址。',
    })
  })
})

describe('会话响应校验', () => {
  const session = {
    user: { id: 'user-1', name: '开发者', email: 'user@example.test' },
    session: { id: 'session-1', expiresAt: '2099-01-01T00:00:00.000Z' },
  }

  it('读取完整会话', async () => {
    stubFetch(200, session)
    await expect(getSession()).resolves.toEqual(session)
  })

  it('将未登录的空响应归一为 null', async () => {
    stubFetch(204, null)
    await expect(getSession()).resolves.toBeNull()
  })

  it('拒绝结构不合法的 JSON 响应', async () => {
    stubFetch(200, { ...session, session: { id: 'session-1' } })
    await expect(getSession()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 })
  })
})
