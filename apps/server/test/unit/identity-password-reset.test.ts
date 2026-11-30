import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BotPlatformDomain } from '../../src/modules/bots/bots.schema.ts'
import { createPlatformTools } from '../../src/modules/bots/runtime/platform-tools.ts'
import type { BotRuntimeServices } from '../../src/modules/bots/runtime/tool-types.ts'
import { createBotDelegation, type BotActor } from '../../src/modules/identity/identity.bot-delegation.ts'
import {
  resetUserPasswordByEmail,
  type PasswordHasherAuth,
  validateNewPassword,
} from '../../src/modules/identity/identity.password.ts'
import { authAccount, authSession, authUser, authVerification } from '../../src/modules/identity/identity.tables.ts'
import type { Database } from '../../src/platform/database/client.ts'
import { ERROR_CODES } from '../../src/platform/http/error-codes.ts'
import { ApiError } from '../../src/platform/http/errors.ts'
import { createTestApp } from '../support/create-test-app.ts'

interface FakeResetDbOptions {
  user?: { id: string; email: string; name: string }
  lockedUser?: { id: string; email: string; name: string } | null
  existingAccount?: { id: string }
  revokedSessions?: Array<{ id: string }>
}

function createFakeResetDb(options: FakeResetDbOptions) {
  const calls: {
    updatedAccounts: Array<{ password?: string; updated_at?: Date }>
    insertedAccounts: Array<Record<string, unknown>>
    deletedTables: unknown[]
    hashCalledBeforeTransaction: boolean
  } = {
    updatedAccounts: [],
    insertedAccounts: [],
    deletedTables: [],
    hashCalledBeforeTransaction: false,
  }

  let hashed = false

  const tx = {
    select() {
      return {
        from(table: unknown) {
          return {
            where() {
              if (table === authUser) {
                return {
                  async for() {
                    const row = options.lockedUser === undefined ? options.user : options.lockedUser
                    return row ? [row] : []
                  },
                }
              }
              if (table === authAccount) {
                return {
                  async limit() {
                    return options.existingAccount ? [options.existingAccount] : []
                  },
                }
              }
              throw new Error('意外的事务查询表')
            },
          }
        },
      }
    },
    update(table: unknown) {
      assert.equal(table, authAccount)
      return {
        set(values: { password?: string; updated_at?: Date }) {
          return {
            async where() {
              calls.updatedAccounts.push(values)
              return []
            },
          }
        },
      }
    },
    insert(table: unknown) {
      assert.equal(table, authAccount)
      return {
        async values(values: Record<string, unknown>) {
          calls.insertedAccounts.push(values)
          return []
        },
      }
    },
    delete(table: unknown) {
      calls.deletedTables.push(table)
      return {
        where() {
          if (table === authSession) {
            return {
              async returning() {
                return options.revokedSessions ?? []
              },
            }
          }
          if (table === authVerification) {
            return Promise.resolve([])
          }
          throw new Error('意外的删除表')
        },
      }
    },
  }

  const db = {
    select() {
      return {
        from(table: unknown) {
          assert.equal(table, authUser)
          return {
            where() {
              return {
                async limit() {
                  return options.user ? [options.user] : []
                },
              }
            },
          }
        },
      }
    },
    async transaction<T>(fn: (trx: typeof tx) => Promise<T>): Promise<T> {
      calls.hashCalledBeforeTransaction = hashed
      return fn(tx)
    },
  } as unknown as Database

  const auth = {
    $context: Promise.resolve({
      password: {
        async hash(password: string) {
          hashed = true
          return `hashed:${password}`
        },
      },
    }),
  } as unknown as PasswordHasherAuth

  return { db, auth, calls }
}

test('validateNewPassword 拒绝过短或过长密码', () => {
  assert.doesNotThrow(() => validateNewPassword('12345678'))
  assert.doesNotThrow(() => validateNewPassword('a'.repeat(128)))
  assert.throws(
    () => validateNewPassword('1234567'),
    (error: unknown) => error instanceof ApiError && error.code === ERROR_CODES.VALIDATION_ERROR,
  )
  assert.throws(
    () => validateNewPassword('a'.repeat(129)),
    (error: unknown) => error instanceof ApiError && error.code === ERROR_CODES.VALIDATION_ERROR,
  )
})

test('resetUserPasswordByEmail 校验邮箱格式并拒绝不存在用户', async () => {
  const { db, auth } = createFakeResetDb({})
  await assert.rejects(
    () => resetUserPasswordByEmail(db, auth, 'not-an-email', 'NewPass123!'),
    (error: unknown) => error instanceof ApiError && error.code === ERROR_CODES.VALIDATION_ERROR,
  )
  await assert.rejects(
    () => resetUserPasswordByEmail(db, auth, 'missing@example.test', 'NewPass123!'),
    (error: unknown) => error instanceof ApiError && error.code === ERROR_CODES.NOT_FOUND,
  )
})

test('resetUserPasswordByEmail 在事务外计算哈希、更新已有凭据、撤销会话并清理重置令牌', async () => {
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'member@example.test', name: '成员甲' }
  const { db, auth, calls } = createFakeResetDb({
    user,
    existingAccount: { id: '22222222-2222-4222-8222-222222222222' },
    revokedSessions: [{ id: 's1' }, { id: 's2' }],
  })

  const result = await resetUserPasswordByEmail(db, auth, '  MEMBER@Example.Test ', 'NewPass123!')
  assert.deepEqual(result, {
    userId: user.id,
    email: user.email,
    name: user.name,
    revokedSessionCount: 2,
  })
  assert.equal(calls.hashCalledBeforeTransaction, true)
  assert.equal(calls.updatedAccounts.length, 1)
  assert.equal(calls.updatedAccounts[0]?.password, 'hashed:NewPass123!')
  assert.equal(calls.insertedAccounts.length, 0)
  assert.deepEqual(calls.deletedTables, [authSession, authVerification])
})

test('resetUserPasswordByEmail 在缺失 credential 凭据行时补建凭据记录', async () => {
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'member@example.test', name: '成员乙' }
  const { db, auth, calls } = createFakeResetDb({
    user,
    existingAccount: undefined,
    revokedSessions: [],
  })

  const result = await resetUserPasswordByEmail(db, auth, user.email, 'NewPass456!')
  assert.equal(result.revokedSessionCount, 0)
  assert.equal(calls.updatedAccounts.length, 0)
  assert.equal(calls.insertedAccounts.length, 1)
  assert.equal(calls.insertedAccounts[0]?.provider_id, 'credential')
  assert.equal(calls.insertedAccounts[0]?.account_id, user.id)
  assert.equal(calls.insertedAccounts[0]?.user_id, user.id)
  assert.equal(calls.insertedAccounts[0]?.password, 'hashed:NewPass456!')
  assert.deepEqual(calls.deletedTables, [authSession, authVerification])
})

test('平台重置密码接口不在 Bot 平台工具白名单内，且运行时拒绝 Bot 委托身份', async (t) => {
  const actor: BotActor = {
    credential: 'bot',
    user: { id: '11111111-1111-4111-8111-111111111111', name: '平台管理员', email: 'root@example.test' },
    viaBotId: 'bot',
    runId: 'run',
    teamId: 'team',
    leaseEpoch: 1,
  }
  const allDomains: BotPlatformDomain[] = [
    'projects',
    'requirements',
    'bugs',
    'code',
    'pipeline',
    'delivery',
    'knowledge',
  ]
  const tools = createPlatformTools({} as BotRuntimeServices, actor, allDomains)
  assert.equal(
    tools.some((tool) => /password|reset_user|platform_user/i.test(tool.name)),
    false,
  )

  const delegation = createBotDelegation()
  const app = createTestApp({}, { botDelegation: delegation })
  t.after(() => app.close())

  await delegation.withToken(actor, async (token) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/platform/users/reset-password',
      payload: { email: 'member@example.test', newPassword: 'NewPassword123' },
      headers: { authorization: `Bearer ${token}` },
    })
    assert.equal(response.statusCode, 200)
    const body = response.json()
    assert.equal(body.success, false)
    assert.equal(body.code, ERROR_CODES.FORBIDDEN)
  })
})
