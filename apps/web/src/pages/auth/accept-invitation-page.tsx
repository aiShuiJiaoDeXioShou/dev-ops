import { Link } from 'react-router'
import { AcceptInvitationForm } from '@/features/identity/ui/accept-invitation-form'

/** 接受团队邀请页；沿用认证卡片布局。 */
export function Component() {
  return (
    <div className="auth-shell">
      <main className="auth-card">
        <Link className="auth-brand" to="/login" aria-label="返回登录">
          <img src="/prototype/brand.svg" width={29} height={29} alt="" />
          DevOps
        </Link>
        <h1>接受团队邀请</h1>
        <p className="auth-sub">设置密码并补全资料后即可加入当前团队。</p>
        <AcceptInvitationForm />
      </main>
    </div>
  )
}

export default Component
