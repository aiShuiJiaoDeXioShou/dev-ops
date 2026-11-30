import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { SessionProvider } from '@/features/identity/model/session'
import { createQueryClient } from '@/shared/api/query-client'
import { ToastProvider } from '@/shared/ui/toast'
import { server, sessionFixture, success } from '@/test/server'
import { WorkItemList } from './work-item-list'

const projectFixture = {
  id: 'project-1',
  teamId: 'team-1',
  name: '测试项目',
  description: null,
  owner: { userId: 'user-1', name: '测试用户', status: 'active', available: true },
  status: 'active',
  counts: { openRequirements: 1, openBugs: 1 },
  version: 1,
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
}

const listItemsFixture = [
  {
    id: 'item-1',
    projectId: 'project-1',
    number: 1,
    type: 'feature',
    title: '统一事项工作台',
    status: 'in_review',
    assignee: { userId: 'user-1', name: '测试用户', image: null, status: 'active', available: true },
    evidence: {
      verificationCount: 1,
      latestVerdict: 'pending',
      screenshotCount: 2,
      codeReferenceCount: 1,
      checklistTotal: 3,
      checklistDone: 3,
    },
    version: 2,
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-11-10T02:00:00.000Z',
  },
  {
    id: 'item-2',
    projectId: 'project-1',
    number: 2,
    type: 'bug',
    title: '修复列表分页错位',
    status: 'in_progress',
    assignee: null,
    evidence: {
      verificationCount: 0,
      latestVerdict: null,
      screenshotCount: 0,
      codeReferenceCount: 0,
      checklistTotal: 0,
      checklistDone: 0,
    },
    version: 1,
    createdAt: '2026-11-10T01:00:00.000Z',
    updatedAt: '2026-11-10T01:30:00.000Z',
  },
]

function renderList(initialEntry = '/projects/project-1/items') {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ToastProvider>
          <SessionProvider initialUser={sessionFixture.user}>
            <WorkItemList projectId="project-1" />
          </SessionProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('WorkItemList', () => {
  it('展示类型分段计数、待验收快捷筛选和列表证据徽标', async () => {
    const requestedUrls: string[] = []
    server.use(
      http.get('*/api/v1/projects/project-1', () => success(projectFixture)),
      http.get('*/api/v1/projects/project-1/work-items', ({ request }) => {
        requestedUrls.push(request.url)
        const url = new URL(request.url)
        const typeFilter = url.searchParams.get('type')
        const statusFilter = url.searchParams.get('status')
        const filtered = listItemsFixture.filter(
          (item) => (!typeFilter || item.type === typeFilter) && (!statusFilter || item.status === statusFilter),
        )
        return success({
          items: filtered,
          counts: {
            all: 2,
            feature: 1,
            bug: 1,
            chore: 0,
            todo: 0,
            inProgress: 1,
            inReview: 1,
            done: 0,
            cancelled: 0,
          },
          page: 1,
          pageSize: 20,
          total: filtered.length,
        })
      }),
    )

    const user = userEvent.setup()
    renderList()

    expect(await screen.findByText('统一事项工作台')).toBeInTheDocument()
    expect(screen.getByText('修复列表分页错位')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /待验收/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Bug/ }))
    await waitFor(() => expect(screen.queryByText('统一事项工作台')).not.toBeInTheDocument())
    expect(screen.getByText('修复列表分页错位')).toBeInTheDocument()
    expect(requestedUrls.some((url) => url.includes('type=bug'))).toBe(true)
  })

  it('无事项时展示空态并提供新建入口', async () => {
    server.use(
      http.get('*/api/v1/projects/project-1', () => success(projectFixture)),
      http.get('*/api/v1/projects/project-1/work-items', () =>
        success({
          items: [],
          counts: { all: 0, feature: 0, bug: 0, chore: 0, todo: 0, inProgress: 0, inReview: 0, done: 0, cancelled: 0 },
          page: 1,
          pageSize: 20,
          total: 0,
        }),
      ),
    )

    renderList()
    expect(await screen.findByText('还没有事项')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /新建事项/ }).length).toBeGreaterThan(0)
  })
})
