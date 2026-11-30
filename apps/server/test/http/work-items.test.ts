import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApp } from '../support/create-test-app.ts'

test('未登录访问统一事项及流转接口均返回 UNAUTHENTICATED', async (t) => {
  const app = createTestApp()
  t.after(() => app.close())
  const projectId = '00000000-0000-0000-0000-000000000000'
  const itemId = '00000000-0000-0000-0000-000000000000'
  const targetId = '00000000-0000-0000-0000-000000000001'
  const responses = await Promise.all([
    app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/work-items` }),
    app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/work-items`,
      payload: { type: 'feature', title: '统一事项' },
    }),
    app.inject({ method: 'GET', url: `/api/v1/work-items/${itemId}` }),
    app.inject({ method: 'POST', url: `/api/v1/work-items/${itemId}/update`, payload: { version: 1, title: 'x' } }),
    app.inject({ method: 'POST', url: `/api/v1/work-items/${itemId}/start`, payload: { version: 1 } }),
    app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${itemId}/submit`,
      payload: { version: 1, summary: '提交说明' },
    }),
    app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${itemId}/review`,
      payload: { version: 1, decision: 'approve' },
    }),
    app.inject({ method: 'POST', url: `/api/v1/work-items/${itemId}/reopen`, payload: { version: 1 } }),
    app.inject({ method: 'POST', url: `/api/v1/work-items/${itemId}/cancel`, payload: { version: 1 } }),
    app.inject({ method: 'POST', url: `/api/v1/work-items/${itemId}/restore`, payload: { version: 1 } }),
    app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${itemId}/links`,
      payload: { version: 1, targetItemId: targetId },
    }),
    app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${itemId}/links/${targetId}/remove`,
      payload: { version: 1 },
    }),
    app.inject({ method: 'GET', url: `/api/v1/work-items/${itemId}/comments` }),
    app.inject({
      method: 'POST',
      url: `/api/v1/work-items/${itemId}/comments`,
      payload: { bodyMarkdown: '评论' },
    }),
    app.inject({ method: 'GET', url: `/api/v1/work-items/${itemId}/activities` }),
  ])
  for (const response of responses) {
    assert.equal(response.statusCode, 200, response.body)
    assert.equal(response.json().success, false)
    assert.equal(response.json().code, 'UNAUTHENTICATED')
  }
})
