import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { requestPasswordReset } from '@/features/identity/api/auth-client'
import { Button } from '@/shared/ui/controls/button'
import { Input } from '@/shared/ui/controls/input'

/** 请求密码重置邮件；沿用认证卡片布局。 */
export function Component() {
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending) return
    setError('')
    setMessage('')
    const trimmed = email.trim()
    if (!trimmed) return setError('请输入受邀邮箱。')
    setPending(true)
    try {
      await requestPasswordReset(trimmed)
      setMessage('如果邮箱存在，重置邮件已发送。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '发送失败，请稍后重试。')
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
        <h1>找回密码</h1>
        <p className="auth-sub">输入受邀邮箱，重置链接将发送到该邮箱。</p>
        <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
          <label className="field">
            邮箱
            <Input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              disabled={pending}
              placeholder="name@company.com"
              className="h-11"
            />
          </label>
          {message && (
            <p className="field-success" role="status">
              {message}
            </p>
          )}
          <div className="auth-error-slot" aria-live="polite">
            {error ? (
              <p className="field-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
          <Button type="submit" className="login-submit" disabled={pending}>
            {pending ? '发送中…' : '发送重置邮件'}
          </Button>
        </form>
        <p className="auth-footer">
          <Link to="/login">返回登录</Link>
        </p>
      </main>
    </div>
  )
}

export default Component
