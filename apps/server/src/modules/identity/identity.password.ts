import { randomUUID } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { APIError } from 'better-auth/api'
import { and, eq, like } from 'drizzle-orm'
import type { Database } from '../../platform/database/client.ts'
import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { ApiError } from '../../platform/http/errors.ts'
import type { IdentityAuth } from './identity.auth.ts'
import { findUserByEmail } from './identity.repository.ts'
import { normalizeEmail } from './identity.rules.ts'
import { toAuthHeaders } from './identity.session.ts'
import { authAccount, authSession, authUser, authVerification } from './identity.tables.ts'

const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 128

/** 平台管理员或运维重置用户密码的结果摘要；不包含任何密码或哈希信息。 */
export interface ResetUserPasswordResult {
  userId: string
  email: string
  name: string
  revokedSessionCount: number
}

/** 密码哈希依赖子集，兼容完整 Better Auth 实例与单元测试桩。 */
export type PasswordHasherAuth = Pick<IdentityAuth, '$context'>

/**
 * 校验新密码长度是否满足平台认证策略。
 * @param newPassword 待设置的新密码明文。
 * @returns 无返回值；长度合法时直接返回。
 * @throws 长度超出 8–128 字符范围时抛出 VALIDATION_ERROR。
 */
export function validateNewPassword(newPassword: string): void {
  if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
    throw new ApiError(ERROR_CODES.VALIDATION_ERROR, '密码长度必须在 8-128 个字符之间')
  }
}

/**
 * 按邮箱重置用户密码，同时撤销该用户全部登录会话并清理未消费的密码重置令牌。
 * @param db 应用数据库连接。
 * @param auth Better Auth 实例（用于生成与登录校验完全一致的密码哈希）。
 * @param emailInput 目标用户邮箱，会自动去空白并转为小写。
 * @param newPassword 新密码明文，长度需在 8–128 个字符之间。
 * @returns 目标用户标识、邮箱、姓名与被撤销的会话数量。
 * @throws 邮箱或密码不合法时抛出 VALIDATION_ERROR；用户不存在时抛出 NOT_FOUND。
 * @remarks 密码哈希计算在事务外完成以保持数据库事务短小；事务内锁定用户行后原子更新凭据、
 * 删除所有已有会话并清理旧重置令牌，防止并发修改导致凭据或会话状态不一致。
 */
export async function resetUserPasswordByEmail(
  db: Database,
  auth: PasswordHasherAuth,
  emailInput: string,
  newPassword: string,
): Promise<ResetUserPasswordResult> {
  const email = normalizeEmail(emailInput)
  validateNewPassword(newPassword)

  const existingUser = await findUserByEmail(db, email)
  if (!existingUser) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, '用户不存在')
  }

  // 使用 Better Auth 内置密码哈希实现（scrypt），在事务外完成计算避免长时间占用连接。
  const authContext = await auth.$context
  const passwordHash = await authContext.password.hash(newPassword)
  const now = new Date()

  return db.transaction(async (tx) => {
    const [lockedUser] = await tx
      .select({ id: authUser.id, email: authUser.email, name: authUser.name })
      .from(authUser)
      .where(eq(authUser.id, existingUser.id))
      .for('update')

    if (!lockedUser) {
      throw new ApiError(ERROR_CODES.NOT_FOUND, '用户不存在')
    }

    const [existingAccount] = await tx
      .select({ id: authAccount.id })
      .from(authAccount)
      .where(
        and(
          eq(authAccount.user_id, lockedUser.id),
          eq(authAccount.provider_id, 'credential'),
          eq(authAccount.account_id, lockedUser.id),
        ),
      )
      .limit(1)

    if (existingAccount) {
      await tx
        .update(authAccount)
        .set({ password: passwordHash, updated_at: now })
        .where(eq(authAccount.id, existingAccount.id))
    } else {
      await tx.insert(authAccount).values({
        id: randomUUID(),
        account_id: lockedUser.id,
        provider_id: 'credential',
        user_id: lockedUser.id,
        password: passwordHash,
        created_at: now,
        updated_at: now,
      })
    }

    const revokedSessions = await tx
      .delete(authSession)
      .where(eq(authSession.user_id, lockedUser.id))
      .returning({ id: authSession.id })

    await tx
      .delete(authVerification)
      .where(and(eq(authVerification.value, lockedUser.id), like(authVerification.identifier, 'reset-password:%')))

    return {
      userId: lockedUser.id,
      email: lockedUser.email,
      name: lockedUser.name,
      revokedSessionCount: revokedSessions.length,
    }
  })
}

/**
 * 校验当前登录会话用户本次输入的登录密码。
 * @param auth Better Auth 实例。
 * @param headers 原始请求头，用于定位当前 Cookie 会话；不接受 API Token。
 * @param password 用户在敏感操作确认框中输入的当前密码。
 * @returns 密码正确返回 true；密码错误返回 false。
 * @throws 会话失效或其他认证异常时向上抛出，由统一错误处理转换为业务错误。
 * @remarks 只做二次身份确认，不创建新会话、不轮换当前会话，也不在服务端保留输入的密码。
 */
export async function verifySessionPassword(
  auth: IdentityAuth,
  headers: IncomingHttpHeaders,
  password: string,
): Promise<boolean> {
  try {
    const result = await auth.api.verifyPassword({
      body: { password },
      headers: toAuthHeaders(headers),
    })
    return result.status === true
  } catch (error) {
    if (error instanceof APIError && error.body?.code === 'INVALID_PASSWORD') return false
    throw error
  }
}
