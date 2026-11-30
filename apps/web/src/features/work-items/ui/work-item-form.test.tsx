import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/features/identity/model/session'
import { createQueryClient } from '@/shared/api/query-client'
import { ToastProvider } from '@/shared/ui/toast'
import { server, sessionFixture, success } from '@/test/server'
import { WorkItemForm } from './work-item-form'

describe('WorkItemForm', () => {
  it('选择 Bug 类型可一键插入模板，并支持创建并直接开始', async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    if (!originalResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    }
    let submittedBody: Record<string, unknown> | null = null
    const onSaved = vi.fn()
    const onOpenChange = vi.fn()

    server.use(
      http.post('*/api/v1/projects/project-1/work-items', async ({ request }) => {
        submittedBody = (await request.json()) as Record<string, unknown>
        return success({
          id: 'item-created',
          projectId: 'project-1',
          teamId: 'team-1',
          number: 9,
          type: submittedBody.type ?? 'bug',
          title: submittedBody.title,
          descriptionMarkdown: submittedBody.descriptionMarkdown ?? null,
          status: submittedBody.status ?? 'todo',
          assignee: null,
          checklist: [],
          attachments: [],
          verifications: [],
          linkedItems: [],
          linkedCodeReferences: [],
          evidence: {
            verificationCount: 0,
            latestVerdict: null,
            screenshotCount: 0,
            codeReferenceCount: 0,
            checklistTotal: 0,
            checklistDone: 0,
          },
          createdByUserId: 'user-1',
          version: 1,
          createdAt: '2026-11-10T00:00:00.000Z',
          updatedAt: '2026-11-10T00:00:00.000Z',
        })
      }),
    )

    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <SessionProvider initialUser={sessionFixture.user}>
              <WorkItemForm
                projectId="project-1"
                teamId="team-1"
                currentUserId="user-1"
                open
                onOpenChange={onOpenChange}
                onSaved={onSaved}
              />
            </SessionProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await user.click(await screen.findByRole('button', { name: 'Bug' }))
    await user.click(screen.getByRole('button', { name: '插入 Bug 模板' }))
    expect(screen.getByLabelText(/描述/)).toHaveValue('## 现象\n\n\n## 预期\n\n\n## 复现步骤\n1. ')

    await user.type(screen.getByLabelText(/标题/), '弱网下重复提交')
    await user.click(screen.getByRole('switch', { name: /创建并直接开始/ }))
    await user.click(screen.getByRole('button', { name: '创建事项' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('item-created'))
    expect(submittedBody).toMatchObject({
      type: 'bug',
      title: '弱网下重复提交',
      status: 'in_progress',
    })
    if (!originalResizeObserver) {
      Reflect.deleteProperty(globalThis, 'ResizeObserver')
    }
  })
})
