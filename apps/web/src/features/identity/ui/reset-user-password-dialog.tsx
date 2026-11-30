import { useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { isBusinessError } from '@dev-ops/api-client'
import { apiClient } from '@/shared/api/client'
import { describeRequestError } from '@/shared/api/errors'
import { Button } from '@/shared/ui/controls/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/shared/ui/controls/dialog'
import { Input } from '@/shared/ui/controls/input'
import { useToast } from '@/shared/ui/toast'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function resetPasswordErrorMessage(cause: unknown): string {
  if (isBusinessError(cause, 'NOT_FOUND')) return '未找到该邮箱对应的用户。'
  if (isBusinessError(cause, 'FORBIDDEN')) return '只有平台管理员可以重置其他用户密码。'
  return describeRequestError(cause).description
}

/**
 * 平台管理员重置指定用户密码弹窗；关闭或成功后卸载表单，避免密码残留在页面状态中。
 * @returns 触发按钮与重置密码弹窗；失败时保留表单以便更正后重试。
 */
export function ResetUserPasswordDialog() {
  const { showToast } = useToast()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)

  const mutation = useMutation({
    mutationFn: (input: { email: string; newPassword: string }) => apiClient.resetPlatformUserPassword(input),
    onSuccess: (result) => {
      setOpen(false)
      setError('')
      showToast(`已重置 ${result.data.email} 的密码，并撤销 ${result.data.revokedSessionCount} 个登录会话。`, 'success')
    },
    onError: (cause: unknown) => {
      setError(resetPasswordErrorMessage(cause))
    },
  })

  const handleOpenChange = (next: boolean) => {
    if (mutation.isPending) return
    setError('')
    setOpen(next)
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (mutation.isPending) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') ?? '').trim()
    const newPassword = String(form.get('newPassword') ?? '')
    const confirmPassword = String(form.get('confirmPassword') ?? '')
    if (!EMAIL_PATTERN.test(email)) return setError('请输入有效的用户邮箱。')
    if (newPassword.length < 8 || newPassword.length > 128) return setError('新密码长度必须在 8-128 个字符之间。')
    if (newPassword !== confirmPassword) return setError('两次输入的新密码不一致。')
    setError('')
    mutation.mutate({ email, newPassword })
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button ref={triggerRef} type="button" variant="outline" className="max-md:min-h-10">
          重置用户密码
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={!mutation.isPending}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (mutation.isPending) event.preventDefault()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          triggerRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>重置用户密码</DialogTitle>
          <DialogDescription>
            重置后目标用户的原有登录会话和未使用的重置链接会立即失效，请将新密码通过安全渠道告知该用户。
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <fieldset className="space-y-4" disabled={mutation.isPending}>
            <label className="field">
              用户邮箱
              <Input name="email" type="email" autoComplete="off" placeholder="user@example.com" />
            </label>
            <label className="field">
              新密码
              <Input name="newPassword" type="password" autoComplete="new-password" placeholder="至少 8 个字符" />
            </label>
            <label className="field">
              确认新密码
              <Input name="confirmPassword" type="password" autoComplete="new-password" placeholder="再次输入新密码" />
            </label>
          </fieldset>
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => handleOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? '重置中…' : '确认重置'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 平台管理页中的用户密码重置分组，仅平台 root 可见；服务端仍会独立校验身份。
 * @returns 带说明与弹窗入口的密码重置分组区域。
 */
export function PlatformUserPasswordSection() {
  return (
    <section aria-label="用户密码重置" className="mt-8 min-w-0 border-t border-border pt-6">
      <div className="settings-section-head flex-wrap">
        <div>
          <h2 className="settings-section-title">用户密码重置</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            在未配置邮件或成员无法自助找回时，按邮箱直接重置用户密码并撤销其全部已有登录会话。
          </p>
        </div>
        <ResetUserPasswordDialog />
      </div>
    </section>
  )
}
