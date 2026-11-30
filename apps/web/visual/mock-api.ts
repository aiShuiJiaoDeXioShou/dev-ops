import type { Page } from '@playwright/test'
import { apiFixtures, VISUAL_IDS } from './fixtures'

/** 视觉回归测试的附件策略；与后端默认上限保持一致。 */
const attachmentPolicy = {
  maxFileBytes: 52_428_800,
  maxFilesPerSubmit: 10,
  maxFilesPerRecord: 50,
  tempRetentionHours: 24,
}

function envelope(data: unknown) {
  return { success: true, code: 'OK', message: 'ok', requestId: 'visual-request', data }
}

function emptyPage() {
  return envelope({ items: [], page: 1, pageSize: 20, total: 0 })
}

/** 用于验证截图画廊渲染的 160x96 模拟界面截图 PNG 字节，完全离线确定。 */
const SAMPLE_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAKAAAABgCAYAAACaJ3mZAAABRElEQVR4nO3SsXECAQADwW/GlblsOjCBE4aAwFAD0b3RauZyBXt8fV+fUtVRH9B2ACoNQKUBqDQAlQag0gBUGoBKA1BpACoNQKUBqDQAlQag0gBU2nH9vT/P0O3+0GAACkAAdwNQAAK4G4ACEMDdABSAAO4GoAB8B+Dl508nDUABCOBuAApAAHcDUAACuBuAAhDA3QAUgADuBqAABHA3AAUggLsBKAAB3G0CoD4rAAUggLsBKAAB3A1AAQjgbv8OoJ13AFo6AC0dgJYOQEsHoKUD0NIBaOkAtHQAWjoALR2Alg5ASwegpQPQ0gFo6QC0dABaOgAtHYCWDkBLB6ClA9DSAWjpALR0AFo6AC0dgJYOQEsHoKUD0NIBaOkAtHQAWjoALd0EQH1WAApAAHcDUAACuBuAAhDA3QAUgADuBqAABHC3F7VZgJ108CH7AAAAAElFTkSuQmCC',
  'base64',
)

const VISUAL_SHOT_ID = '99999999-9999-4999-8999-999999999991'
const VISUAL_ITEM_2_ID = '99999999-9999-4999-8999-999999999992'
const VISUAL_ITEM_3_ID = '99999999-9999-4999-8999-999999999993'

const adminOwner = {
  userId: VISUAL_IDS.userId,
  name: '管理员',
  image: null,
  status: 'active' as const,
  available: true,
}

const visualShotAttachment = {
  id: VISUAL_SHOT_ID,
  fileName: 'items-desktop-1440.png',
  sizeBytes: SAMPLE_PNG_BYTES.length,
  contentType: 'image/png',
  sha256: 'a'.repeat(64),
  stage: 'verification' as const,
  kind: 'screenshot' as const,
  uploadedBy: adminOwner,
  createdAt: '2026-11-11T04:10:00.000Z',
  downloadUrl: `/api/v1/attachments/${VISUAL_SHOT_ID}/download`,
}

/** 统一事项列表默认视觉夹具：包含需求、Bug、杂项与验证证据计数。 */
export const visualWorkItems = [
  {
    id: VISUAL_IDS.requirementId,
    projectId: VISUAL_IDS.projectId,
    number: 1,
    type: 'feature' as const,
    title: '统一事项工作台与首屏截图画廊',
    status: 'in_review' as const,
    assignee: adminOwner,
    evidence: {
      verificationCount: 1,
      latestVerdict: 'pending' as const,
      screenshotCount: 1,
      codeReferenceCount: 1,
      checklistTotal: 2,
      checklistDone: 2,
    },
    version: 3,
    createdAt: '2026-11-11T03:50:00.000Z',
    updatedAt: '2026-11-11T04:12:00.000Z',
  },
  {
    id: VISUAL_ITEM_2_ID,
    projectId: VISUAL_IDS.projectId,
    number: 2,
    type: 'bug' as const,
    title: '窄屏切换筛选条件后滚动位置偏移',
    status: 'in_progress' as const,
    assignee: adminOwner,
    evidence: {
      verificationCount: 0,
      latestVerdict: null,
      screenshotCount: 0,
      codeReferenceCount: 0,
      checklistTotal: 0,
      checklistDone: 0,
    },
    version: 1,
    createdAt: '2026-11-11T03:55:00.000Z',
    updatedAt: '2026-11-11T04:05:00.000Z',
  },
  {
    id: VISUAL_ITEM_3_ID,
    projectId: VISUAL_IDS.projectId,
    number: 3,
    type: 'chore' as const,
    title: '清理旧需求与 Bug 冗余迁移脚本',
    status: 'done' as const,
    assignee: null,
    evidence: {
      verificationCount: 1,
      latestVerdict: 'approved' as const,
      screenshotCount: 0,
      codeReferenceCount: 0,
      checklistTotal: 1,
      checklistDone: 1,
    },
    version: 2,
    createdAt: '2026-11-11T03:40:00.000Z',
    updatedAt: '2026-11-11T04:00:00.000Z',
  },
]

const visualWorkItemDetails: Record<string, unknown> = {
  [VISUAL_IDS.requirementId]: {
    ...visualWorkItems[0],
    teamId: VISUAL_IDS.teamId,
    descriptionMarkdown:
      '将原本分离的需求和 Bug 合并为统一事项，在详情首屏平铺展示最新验证证据、真实 Git 提交与截图画廊。',
    checklist: [
      { id: 't1', title: '统一 work-items 后端接口与平滑迁移', done: true },
      { id: 't2', title: 'Web 首屏验证卡片与一键验收通过', done: true },
    ],
    attachments: [visualShotAttachment],
    verifications: [
      {
        id: '88888888-8888-4888-8888-888888888881',
        round: 1,
        summary: '已完成统一事项列表、详情首屏画廊与一键验收交互。',
        commits: [
          {
            sha: '7918a5f443727d57476fd854a1d007a756881002',
            subject: 'feat(web): 重构统一事项与首屏截图画廊',
            pushed: true,
          },
        ],
        diffStat: '8 files changed, +420 -180',
        checks: [
          { name: 'pnpm ui:check', status: 'passed', note: '0 新增违规' },
          { name: 'pnpm --dir apps/web check', status: 'passed', note: null },
        ],
        attachments: [visualShotAttachment],
        verdict: 'pending',
        reviewNote: null,
        submittedBy: adminOwner,
        reviewedBy: null,
        reviewedAt: null,
        createdAt: '2026-11-11T04:10:00.000Z',
      },
    ],
    linkedItems: [
      {
        id: VISUAL_ITEM_2_ID,
        number: 2,
        type: 'bug',
        title: '窄屏切换筛选条件后滚动位置偏移',
        status: 'in_progress',
      },
    ],
    linkedCodeReferences: [
      {
        id: '77777777-7777-4777-8777-777777777771',
        repositoryId: 'ee855a9d-032d-5c92-b022-dbffe6e71efd',
        targetType: 'work_item',
        targetId: VISUAL_IDS.requirementId,
        objectType: 'commit',
        remoteId: '7918a5f',
        title: 'feat(web): 重构统一事项与首屏截图画廊',
        state: 'available',
        url: 'https://example.test/commit/7918a5f',
        lastCheckStatus: 'ok',
        lastErrorCode: null,
        lastCheckedAt: '2026-11-11T04:11:00.000Z',
      },
    ],
    createdByUserId: VISUAL_IDS.userId,
  },
  [VISUAL_ITEM_2_ID]: {
    ...visualWorkItems[1],
    teamId: VISUAL_IDS.teamId,
    descriptionMarkdown: '## 现象\n\n窄屏切换类型筛选时列表头部轻微跳动。',
    checklist: [],
    attachments: [],
    verifications: [],
    linkedItems: [],
    linkedCodeReferences: [],
    createdByUserId: VISUAL_IDS.userId,
  },
  [VISUAL_ITEM_3_ID]: {
    ...visualWorkItems[2],
    teamId: VISUAL_IDS.teamId,
    descriptionMarkdown: '清理旧流程模板及冗余表结构。',
    checklist: [{ id: 't1', title: '确认 0044 迁移脚本测试通过', done: true }],
    attachments: [],
    verifications: [],
    linkedItems: [],
    linkedCodeReferences: [],
    createdByUserId: VISUAL_IDS.userId,
  },
}

/** 产物页需要有数据才能覆盖行布局；使用稳定的合成产物。 */
const artifactPage = envelope({
  items: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      buildId: '22222222-2222-4222-8222-222222222222',
      serviceId: null,
      environment: null,
      artifactType: 'web_test_url',
      versionLabel: 'v0.0.1-visual',
      accessUrl: 'https://example.test/preview',
      source: 'external_system',
      collectedAt: '2026-11-11T03:00:00.000Z',
      status: 'available',
      note: null,
      isLatest: true,
    },
  ],
  page: 1,
  pageSize: 50,
  total: 1,
})

/** 开发环境变量页需要有数据才能覆盖名称、值、状态与操作行。 */
const envVariablePage = envelope({
  items: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      projectId: VISUAL_IDS.projectId,
      environment: 'development',
      name: 'VISUAL_API_BASE_URL',
      kind: 'plain',
      status: 'active',
      version: 1,
      credential: null,
      valuePreview: 'https://api.visual.example.test',
      masked: false,
      invalidReason: null,
      updatedAt: '2026-11-11T03:00:00.000Z',
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
})

const emptyUsage = {
  inputTokens: '0',
  outputTokens: '0',
  cacheReadTokens: '0',
  cacheWriteTokens: '0',
  costUsd: '0',
  unknownCostRuns: 0,
  costKnown: true,
}

/**
 * 为视觉测试安装确定性的 API 模拟。
 * 已采集的接口返回脱敏真实响应；未采集的列表接口返回空列表，避免测试依赖本机后端。
 * @param page Playwright 页面。
 * @returns 安装完成的 Promise。
 */
export async function installApiMocks(page: Page): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const { pathname: path } = url
    if (/\/teams\/[^/]+\/bot-stream$/.test(path)) {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: ready\ndata: {}\n\n' })
    }
    if (/\/teams\/[^/]+\/bot-chats$/.test(path)) {
      return route.fulfill({ json: envelope({ items: [], totalPendingApprovals: 0 }) })
    }
    if (/\/bot-chats\/[^/]+\/rows$/.test(path)) {
      return route.fulfill({ json: envelope({ items: [], hasMore: false, latestUpdatedSeq: 0 }) })
    }
    if (/\/teams\/[^/]+\/bot-(approvals|routines)$/.test(path) || /\/bots\/[^/]+\/tool-policies$/.test(path)) {
      return route.fulfill({ json: envelope({ items: [] }) })
    }
    if (path === '/api/v1/attachments/policy') return route.fulfill({ json: envelope(attachmentPolicy) })
    if (path === `/api/v1/attachments/${VISUAL_SHOT_ID}/download`) {
      return route.fulfill({
        status: 200,
        body: SAMPLE_PNG_BYTES,
        headers: { 'content-type': 'application/octet-stream' },
      })
    }
    if (path === `/api/v1/projects/${VISUAL_IDS.projectId}/work-items`) {
      const typeFilter = url.searchParams.get('type')
      const statusFilter = url.searchParams.get('status')
      const search = (url.searchParams.get('search') ?? '').trim().toLowerCase()
      const pageNum = Number(url.searchParams.get('page') ?? 1)
      const pageSize = Number(url.searchParams.get('pageSize') ?? 20)
      const filtered = visualWorkItems.filter((item) => {
        if (typeFilter && item.type !== typeFilter) return false
        if (statusFilter && item.status !== statusFilter) return false
        if (search && !item.title.toLowerCase().includes(search) && `#${item.number}` !== search) return false
        return true
      })
      const start = (pageNum - 1) * pageSize
      return route.fulfill({
        json: envelope({
          items: filtered.slice(start, start + pageSize),
          counts: {
            all: visualWorkItems.length,
            feature: visualWorkItems.filter((item) => item.type === 'feature').length,
            bug: visualWorkItems.filter((item) => item.type === 'bug').length,
            chore: visualWorkItems.filter((item) => item.type === 'chore').length,
            todo: visualWorkItems.filter((item) => item.status === 'todo').length,
            inProgress: visualWorkItems.filter((item) => item.status === 'in_progress').length,
            inReview: visualWorkItems.filter((item) => item.status === 'in_review').length,
            done: visualWorkItems.filter((item) => item.status === 'done').length,
            cancelled: visualWorkItems.filter((item) => item.status === 'cancelled').length,
          },
          page: pageNum,
          pageSize,
          total: filtered.length,
        }),
      })
    }
    const detailMatch = /^\/api\/v1\/work-items\/([^/]+)$/.exec(path)
    if (detailMatch?.[1]) {
      const detail = visualWorkItemDetails[detailMatch[1]] ?? visualWorkItemDetails[VISUAL_IDS.requirementId]
      return route.fulfill({ json: envelope(detail) })
    }
    if (/^\/api\/v1\/work-items\/[^/]+\/(comments|activities)$/.test(path)) {
      return route.fulfill({ json: emptyPage() })
    }
    if (path === `/api/v1/projects/${VISUAL_IDS.projectId}/tool-capabilities`) {
      return route.fulfill({ json: envelope({ capabilities: [] }) })
    }
    if (path === `/api/v1/projects/${VISUAL_IDS.projectId}/artifacts`) {
      return route.fulfill({ json: artifactPage })
    }
    if (path === `/api/v1/projects/${VISUAL_IDS.projectId}/environments/development/variables`) {
      return route.fulfill({ json: envVariablePage })
    }
    if (path.endsWith('/bot-context')) {
      return route.fulfill({ json: envelope({ content: '', version: 0, updatedBy: null, updatedAt: null }) })
    }
    if (path.endsWith('/bot-prompt-templates') || path.endsWith('/bot-memories')) {
      return route.fulfill({ json: envelope({ items: [], nextCursor: null }) })
    }
    if (path.endsWith('/bot-mcp-servers')) {
      return route.fulfill({ json: envelope({ items: [], nextCursor: null, canManage: true }) })
    }
    if (path.endsWith('/bot-usage')) {
      return route.fulfill({
        json: envelope({
          month: url.searchParams.get('month') ?? '2026-11',
          monthlyLimitUsd: null,
          total: emptyUsage,
          byBot: [],
          byDay: [],
          nextBotCursor: null,
        }),
      })
    }
    if (/\/bot-model-(connections|catalog)$/.test(path)) {
      const sample = apiFixtures[path]
      return route.fulfill({ json: sample ?? envelope([]) })
    }
    const fixture = apiFixtures[path]
    const directory = url.searchParams.get('path')
    if (
      path.endsWith('/tree') &&
      directory !== null &&
      fixture &&
      typeof fixture === 'object' &&
      'data' in fixture &&
      fixture.data &&
      typeof fixture.data === 'object' &&
      'entries' in fixture.data &&
      Array.isArray(fixture.data.entries)
    ) {
      const prefix = directory ? `${directory}/` : ''
      const entries = fixture.data.entries.filter((entry: unknown) => {
        if (!entry || typeof entry !== 'object' || !('path' in entry) || typeof entry.path !== 'string') return false
        return (
          entry.path.startsWith(prefix) &&
          entry.path.length > prefix.length &&
          !entry.path.slice(prefix.length).includes('/')
        )
      })
      return route.fulfill({ json: { ...fixture, data: { ...fixture.data, entries } } })
    }
    if (fixture) return route.fulfill({ json: fixture })
    if (/^\/api\/v1\/projects\/[^/]+\/repositories$/.test(path)) return route.fulfill({ json: envelope([]) })
    return route.fulfill({ json: emptyPage() })
  })
}
