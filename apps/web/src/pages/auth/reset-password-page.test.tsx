import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { server } from '@/test/server'
import ResetPasswordPage from './reset-password-page'

describe('ResetPasswordPage', () => {
  it('缺少或失效令牌时直接给出重新申请入口，不渲染无效表单', () => {
    render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('重置链接无效或已过期')
    expect(screen.getByRole('link', { name: '重新申请重置邮件' })).toHaveAttribute('href', '/forgot-password')
    expect(screen.queryByLabelText('新密码')).not.toBeInTheDocument()
  })

  it('有效令牌提交成功后展示成功状态与前往登录入口', async () => {
    let submitted: unknown = null
    server.use(
      http.post('*/api/v1/auth/reset-password', async ({ request }) => {
        submitted = await request.json()
        return HttpResponse.json({ status: true })
      }),
    )

    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/reset-password?token=reset-token-123']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    )

    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.type(screen.getByLabelText('确认密码'), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: '更新密码' }))

    expect(await screen.findByRole('status')).toHaveTextContent('密码已更新，已有登录会话已失效')
    expect(screen.getByRole('link', { name: '前往登录' })).toHaveAttribute('href', '/login')
    expect(submitted).toEqual({ token: 'reset-token-123', newPassword: 'NewPassword123' })
  })

  it('服务端返回过期令牌时展示友好中文提示', async () => {
    server.use(
      http.post('*/api/v1/auth/reset-password', () =>
        HttpResponse.json({ code: 'INVALID_TOKEN', message: 'Invalid token' }, { status: 400 }),
      ),
    )

    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/reset-password?token=expired-token']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    )

    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.type(screen.getByLabelText('确认密码'), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: '更新密码' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('重置链接无效或已过期，请重新申请。')
  })
})
