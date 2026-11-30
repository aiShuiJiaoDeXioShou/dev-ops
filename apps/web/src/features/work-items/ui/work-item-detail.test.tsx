import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { SessionProvider } from '@/features/identity/model/session'
import { createQueryClient } from '@/shared/api/query-client'
import { ToastProvider } from '@/shared/ui/toast'
import { server, sessionFixture, success } from '@/test/server'
import { WorkItemDetailPane } from './work-item-detail'

const verificationScreenshot = {
  id: 'att-shot-1',
  fileName: 'desktop-1440.png',
  sizeBytes: 12000,
  contentType: 'image/png',
  sha256: 'b'.repeat(64),
  stage: 'verification',
  kind: 'screenshot',
  uploadedBy: { userId: 'user-1', name: '测试用户', image: null, status: 'active', available: true },
  createdAt: '2026-11-10T01:00:00.000Z',
  downloadUrl: '/api/v1/attachments/att-shot-1/download',
}

const detailFixture = {
  id: 'item-1',
  projectId: 'project-1',
  teamId: 'team-1',
  number: 12,
  type: 'feature',
  title: '首屏验证截图画廊',
  descriptionMarkdown: '改造详情首屏直接展示截图和真实提交记录。',
  status: 'in_review',
  assignee: { userId: 'user-1', name: '测试用户', image: null, status: 'active', available: true },
  checklist: [{ id: 't1', title: '完成后端验证接口', done: true }],
  attachments: [verificationScreenshot],
  verifications: [
    {
      id: 'ver-1',
      round: 1,
      summary: '已完成首屏画廊与一键验收按钮',
      commits: [{ sha: 'abc1234567890', subject: 'feat(web): 统一事项详情页', pushed: true }],
      diffStat: '4 files changed, +210 -35',
      checks: [{ name: 'pnpm ui:check', status: 'passed', note: '0 新增违规' }],
      attachments: [verificationScreenshot],
      verdict: 'pending',
      reviewNote: null,
      submittedBy: { userId: 'user-1', name: '测试用户', image: null, status: 'active', available: true },
      reviewedBy: null,
      reviewedAt: null,
      createdAt: '2026-11-10T01:00:00.000Z',
    },
  ],
  linkedItems: [],
  linkedCodeReferences: [],
  evidence: {
    verificationCount: 1,
    latestVerdict: 'pending',
    screenshotCount: 1,
    codeReferenceCount: 0,
    checklistTotal: 1,
    checklistDone: 1,
  },
  createdByUserId: 'user-1',
  version: 3,
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T01:05:00.000Z',
}

describe('WorkItemDetailPane', () => {
  it('在详情首屏展示最新验证证据、提交记录、截图画廊，并支持一键验收通过', async () => {
    let reviewBody: Record<string, unknown> | null = null
    // JSDOM 无真实 createObjectURL 时提供桩实现，验证图片缩略图流程。
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-shot-1')
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    server.use(
      http.get('*/api/v1/work-items/item-1', () => success(detailFixture)),
      http.get('*/api/v1/projects/project-1', () =>
        success({
          id: 'project-1',
          teamId: 'team-1',
          name: '测试项目',
          description: null,
          owner: { userId: 'user-1', name: '测试用户', status: 'active', available: true },
          status: 'active',
          counts: { openRequirements: 1, openBugs: 0 },
          version: 1,
          createdAt: '2026-11-10T00:00:00.000Z',
          updatedAt: '2026-11-10T00:00:00.000Z',
        }),
      ),
      http.get('*/api/v1/work-items/item-1/comments', () => success({ items: [], page: 1, pageSize: 50, total: 0 })),
      http.get('*/api/v1/projects/project-1/tool-capabilities', () => success({ capabilities: [] })),
      http.get('*/api/v1/projects/project-1/repositories', () => success([])),
      http.get(
        '*/api/v1/attachments/att-shot-1/download',
        () =>
          new HttpResponse(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'content-type': 'application/octet-stream' },
          }),
      ),
      http.post('*/api/v1/work-items/item-1/review', async ({ request }) => {
        reviewBody = (await request.json()) as Record<string, unknown>
        return success({
          ...detailFixture,
          status: 'done',
          version: 4,
          verifications: [
            {
              ...detailFixture.verifications[0],
              verdict: 'approved',
              reviewedBy: detailFixture.assignee,
              reviewedAt: '2026-11-10T02:00:00.000Z',
            },
          ],
        })
      }),
    )

    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <SessionProvider initialUser={sessionFixture.user}>
              <WorkItemDetailPane workItemId="item-1" onClose={vi.fn()} />
            </SessionProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('heading', { name: '首屏验证截图画廊' })).toBeInTheDocument()
    expect(screen.getByText('已完成首屏画廊与一键验收按钮')).toBeInTheDocument()
    expect(screen.getByText('abc1234')).toBeInTheDocument()
    expect(screen.getByText('pnpm ui:check')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '放大查看截图 desktop-1440.png' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '验收通过' }))

    await waitFor(() => expect(reviewBody).toEqual({ version: 3, decision: 'approve' }))
    expect(await screen.findByRole('button', { name: '重新打开' })).toBeInTheDocument()

    createUrlSpy.mockRestore()
    revokeUrlSpy.mockRestore()
  })
})
