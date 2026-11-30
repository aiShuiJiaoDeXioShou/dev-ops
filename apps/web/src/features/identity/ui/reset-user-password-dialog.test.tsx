import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { createQueryClient } from '@/shared/api/query-client'
import { ToastProvider } from '@/shared/ui/toast'
import { server } from '@/test/server'
import { PlatformUserPasswordSection } from './reset-user-password-dialog'

function renderSection() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ToastProvider>
        <PlatformUserPasswordSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('PlatformUserPasswordSection', () => {
  it('校验表单输入，提交成功后关闭弹窗、归还焦点并提示撤销会话数', async () => {
    let submittedBody: unknown = null
    server.use(
      http.post('*/api/v1/platform/users/reset-password', async ({ request }) => {
        submittedBody = await request.json()
        return HttpResponse.json({
          success: true,
          code: 'OK',
          message: 'OK',
          requestId: 'trace-1',
          data: {
            userId: '11111111-1111-4111-8111-111111111111',
            email: 'member@example.test',
            name: '成员甲',
            revokedSessionCount: 2,
          },
        })
      }),
    )

    const user = userEvent.setup()
    renderSection()

    const trigger = screen.getByRole('button', { name: '重置用户密码' })
    await user.click(trigger)
    expect(screen.getByRole('dialog', { name: '重置用户密码' })).toBeInTheDocument()

    await user.type(screen.getByLabelText('用户邮箱'), 'member@example.test')
    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.type(screen.getByLabelText('确认新密码'), 'Mismatch123')
    await user.click(screen.getByRole('button', { name: '确认重置' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('两次输入的新密码不一致。')
    expect(submittedBody).toBeNull()

    await user.clear(screen.getByLabelText('确认新密码'))
    await user.type(screen.getByLabelText('确认新密码'), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: '确认重置' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '重置用户密码' })).not.toBeInTheDocument()
    })
    expect(submittedBody).toEqual({
      email: 'member@example.test',
      newPassword: 'NewPassword123',
    })
    expect(document.querySelector('#toast[data-variant="success"]')).toHaveTextContent(
      '已重置 member@example.test 的密码，并撤销 2 个登录会话。',
    )
    expect(trigger).toHaveFocus()
  })

  it('目标用户不存在时保留弹窗并展示可读错误', async () => {
    server.use(
      http.post('*/api/v1/platform/users/reset-password', () =>
        HttpResponse.json({
          success: false,
          code: 'NOT_FOUND',
          message: '用户不存在',
          requestId: 'trace-2',
        }),
      ),
    )

    const user = userEvent.setup()
    renderSection()

    await user.click(screen.getByRole('button', { name: '重置用户密码' }))
    await user.type(screen.getByLabelText('用户邮箱'), 'missing@example.test')
    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.type(screen.getByLabelText('确认新密码'), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: '确认重置' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('未找到该邮箱对应的用户。')
    expect(screen.getByRole('dialog', { name: '重置用户密码' })).toBeInTheDocument()
  })
})
