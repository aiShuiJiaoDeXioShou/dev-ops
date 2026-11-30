import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { resetPassword } from '@/features/identity/api/auth-client'
import { Button } from '@/shared/ui/controls/button'
import { Input } from '@/shared/ui/controls/input'

/** 使用重置令牌设置新密码。 */
export function Component() {
  const [params] = useSearchParams()
  const token = (params.get('token') ?? '').trim()
  const tokenError = params.get('error')
  const hasInvalidToken = !token || tokenError === 'INVALID_TOKEN'
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [completed, setCompleted] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    setError('')
    if (hasInvalidToken) return setError('重置链接无效或缺少令牌，请重新申请重置邮件。')
    if (password.length < 8 || password.length > 128) return setError('密码长度必须在 8-128 个字符之间。')
    if (password !== confirm) return setError('两次输入的密码不一致。')
    setPending(true)
    try {
      await resetPassword(token, password)
      setPassword('')
      setConfirm('')
      setCompleted(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '重置失败，请稍后重试。')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="auth-shell">
      <main className="auth-card">
        <Link className="auth-brand" to="/login" aria-label="返回登录">
          <img src="/prototype/brand.svg" width={29} height={29} alt="" />
          DevOps
        </Link>
        <h1>设置新密码</h1>
        <p className="auth-sub">设置新的登录密码后返回工作台，重置完成后旧登录会话会自动失效。</p>
        {hasInvalidToken ? (
          <div className="auth-form">
            <p className="field-error" role="alert">
              重置链接无效或已过期，请重新申请重置邮件或联系平台管理员协助重置。
            </p>
            <Button asChild className="login-submit">
              <Link to="/forgot-password">重新申请重置邮件</Link>
            </Button>
          </div>
        ) : completed ? (
          <div className="auth-form">
            <p className="field-success" role="status">
              密码已更新，已有登录会话已失效，请使用新密码重新登录。
            </p>
            <Button asChild className="login-submit">
              <Link to="/login">前往登录</Link>
            </Button>
          </div>
        ) : (
          <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
            <label className="field">
              新密码
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                disabled={pending}
                placeholder="至少 8 个字符"
                className="h-11"
              />
            </label>
            <label className="field">
              确认密码
              <Input
                type="password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
                disabled={pending}
                placeholder="再次输入新密码"
                className="h-11"
              />
            </label>
            <div className="auth-error-slot" aria-live="polite">
              {error ? (
                <p className="field-error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <Button type="submit" className="login-submit" disabled={pending}>
              {pending ? '提交中…' : '更新密码'}
            </Button>
          </form>
        )}
        <p className="auth-footer">
          <Link to="/login">返回登录</Link>
          {!hasInvalidToken && !completed ? (
            <>
              {' · '}
              <Link to="/forgot-password">重新发送重置邮件</Link>
            </>
          ) : null}
        </p>
      </main>
    </div>
  )
}

export default Component
