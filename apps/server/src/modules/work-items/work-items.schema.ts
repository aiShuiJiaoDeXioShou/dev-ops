import { Type } from 'typebox'
import { apiResponseSchema } from '../../platform/http/response.ts'
import { avatarImageSchema } from '../identity/identity.avatar.ts'

const uuidSchema = Type.String({ pattern: '^[0-9a-fA-F-]{36}$' })

export const workItemTypeSchema = Type.Union([Type.Literal('feature'), Type.Literal('bug'), Type.Literal('chore')])

export const workItemStatusSchema = Type.Union([
  Type.Literal('todo'),
  Type.Literal('in_progress'),
  Type.Literal('in_review'),
  Type.Literal('done'),
  Type.Literal('cancelled'),
])

const verdictSchema = Type.Union([Type.Literal('pending'), Type.Literal('approved'), Type.Literal('rejected')])
const checkStatusSchema = Type.Union([Type.Literal('passed'), Type.Literal('failed'), Type.Literal('skipped')])
const attachmentStageSchema = Type.Union([Type.Literal('context'), Type.Literal('verification')])
const attachmentKindSchema = Type.Union([
  Type.Literal('screenshot'),
  Type.Literal('video'),
  Type.Literal('design'),
  Type.Literal('report'),
  Type.Literal('other'),
])

const ownerSchema = Type.Object({
  userId: uuidSchema,
  name: Type.String(),
  image: avatarImageSchema,
  status: Type.Union([Type.Literal('active'), Type.Literal('disabled'), Type.Literal('missing')]),
  available: Type.Boolean(),
})

const checklistItemSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,36}$' }),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    done: Type.Boolean(),
  },
  { additionalProperties: false },
)

const verificationCommitSchema = Type.Object(
  {
    sha: Type.String({ minLength: 7, maxLength: 64 }),
    subject: Type.String({ minLength: 1, maxLength: 300 }),
    pushed: Type.Boolean(),
  },
  { additionalProperties: false },
)

const verificationCheckSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 160 }),
    status: checkStatusSchema,
    note: Type.Optional(Type.Union([Type.String({ maxLength: 1000 }), Type.Null()])),
  },
  { additionalProperties: false },
)

const attachmentSummarySchema = Type.Object({
  id: uuidSchema,
  fileName: Type.String(),
  sizeBytes: Type.Integer(),
  contentType: Type.Union([Type.String(), Type.Null()]),
  sha256: Type.String(),
  stage: attachmentStageSchema,
  kind: attachmentKindSchema,
  uploadedBy: ownerSchema,
  createdAt: Type.String(),
  downloadUrl: Type.String(),
  contentAvailable: Type.Optional(Type.Literal(false)),
})

const evidenceSummarySchema = Type.Object({
  verificationCount: Type.Integer(),
  latestVerdict: Type.Union([verdictSchema, Type.Null()]),
  screenshotCount: Type.Integer(),
  codeReferenceCount: Type.Integer(),
  checklistTotal: Type.Integer(),
  checklistDone: Type.Integer(),
})

const listItemSchema = Type.Object({
  id: uuidSchema,
  projectId: uuidSchema,
  number: Type.Integer(),
  type: workItemTypeSchema,
  title: Type.String(),
  status: workItemStatusSchema,
  assignee: Type.Union([ownerSchema, Type.Null()]),
  evidence: evidenceSummarySchema,
  version: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
})

const listCountsSchema = Type.Object({
  all: Type.Integer(),
  feature: Type.Integer(),
  bug: Type.Integer(),
  chore: Type.Integer(),
  todo: Type.Integer(),
  inProgress: Type.Integer(),
  inReview: Type.Integer(),
  done: Type.Integer(),
  cancelled: Type.Integer(),
})

const linkedItemSchema = Type.Object({
  id: uuidSchema,
  number: Type.Integer(),
  type: workItemTypeSchema,
  title: Type.String(),
  status: workItemStatusSchema,
})

const linkedCodeReferenceSchema = Type.Object({
  id: uuidSchema,
  repositoryId: uuidSchema,
  targetType: Type.String(),
  targetId: uuidSchema,
  objectType: Type.String(),
  remoteId: Type.String(),
  title: Type.Union([Type.String(), Type.Null()]),
  state: Type.Union([Type.String(), Type.Null()]),
  url: Type.Union([Type.String(), Type.Null()]),
  lastCheckStatus: Type.String(),
  lastErrorCode: Type.Union([Type.String(), Type.Null()]),
  lastCheckedAt: Type.Union([Type.String(), Type.Null()]),
})

const verificationSchema = Type.Object({
  id: uuidSchema,
  round: Type.Integer(),
  summary: Type.String(),
  commits: Type.Array(verificationCommitSchema),
  diffStat: Type.Union([Type.String(), Type.Null()]),
  checks: Type.Array(verificationCheckSchema),
  attachments: Type.Array(attachmentSummarySchema),
  verdict: verdictSchema,
  reviewNote: Type.Union([Type.String(), Type.Null()]),
  submittedBy: ownerSchema,
  reviewedBy: Type.Union([ownerSchema, Type.Null()]),
  reviewedAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
})

const detailSchema = Type.Object({
  ...listItemSchema.properties,
  teamId: uuidSchema,
  descriptionMarkdown: Type.Union([Type.String(), Type.Null()]),
  checklist: Type.Array(checklistItemSchema),
  attachments: Type.Array(attachmentSummarySchema),
  verifications: Type.Array(verificationSchema),
  linkedItems: Type.Array(linkedItemSchema),
  linkedCodeReferences: Type.Array(linkedCodeReferenceSchema),
  createdByUserId: uuidSchema,
})

const commentSchema = Type.Object({
  id: uuidSchema,
  teamId: uuidSchema,
  projectId: Type.Union([uuidSchema, Type.Null()]),
  entityType: Type.String(),
  entityId: uuidSchema,
  authorUserId: uuidSchema,
  authorName: Type.String(),
  authorImage: avatarImageSchema,
  bodyMarkdown: Type.String(),
  createdAt: Type.String(),
})

const activitySchema = Type.Object({
  id: uuidSchema,
  teamId: uuidSchema,
  projectId: Type.Union([uuidSchema, Type.Null()]),
  entityType: Type.String(),
  entityId: uuidSchema,
  action: Type.String(),
  actorUserId: uuidSchema,
  viaBotId: Type.Optional(uuidSchema),
  changes: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
  reason: Type.Union([Type.String(), Type.Null()]),
  note: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
})

export const projectWorkItemParamsSchema = Type.Object({ projectId: uuidSchema })
export const workItemParamsSchema = Type.Object({ workItemId: uuidSchema })
export const workItemLinkParamsSchema = Type.Object({ workItemId: uuidSchema, targetItemId: uuidSchema })

export const workItemListQuerySchema = Type.Object({
  search: Type.Optional(Type.String({ maxLength: 200 })),
  type: Type.Optional(workItemTypeSchema),
  status: Type.Optional(workItemStatusSchema),
  assigneeId: Type.Optional(uuidSchema),
  assigneeUnavailable: Type.Optional(Type.Boolean()),
  page: Type.Optional(Type.Integer({ minimum: 1 })),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
})

export const pageQuerySchema = Type.Object({
  page: Type.Optional(Type.Integer({ minimum: 1 })),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
})

export const createWorkItemBodySchema = Type.Object(
  {
    type: Type.Optional(workItemTypeSchema),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    descriptionMarkdown: Type.Optional(Type.Union([Type.String({ maxLength: 100_000 }), Type.Null()])),
    status: Type.Optional(Type.Union([Type.Literal('todo'), Type.Literal('in_progress')])),
    assigneeUserId: Type.Optional(Type.Union([uuidSchema, Type.Null()])),
    checklist: Type.Optional(Type.Array(checklistItemSchema, { maxItems: 50 })),
    attachmentIds: Type.Optional(Type.Array(uuidSchema, { maxItems: 50, uniqueItems: true })),
    linkedItemIds: Type.Optional(Type.Array(uuidSchema, { maxItems: 20, uniqueItems: true })),
  },
  { additionalProperties: false },
)

export const updateWorkItemBodySchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    type: Type.Optional(workItemTypeSchema),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    descriptionMarkdown: Type.Optional(Type.Union([Type.String({ maxLength: 100_000 }), Type.Null()])),
    assigneeUserId: Type.Optional(Type.Union([uuidSchema, Type.Null()])),
    checklist: Type.Optional(Type.Array(checklistItemSchema, { maxItems: 50 })),
    /** 更新背景/设计稿类（stage=context）附件的完整集合，不影响验收阶段已绑定的测试截图。 */
    attachmentIds: Type.Optional(Type.Array(uuidSchema, { maxItems: 50, uniqueItems: true })),
    /** 增量追加临时附件到指定阶段，不移除已有附件。 */
    addAttachmentIds: Type.Optional(Type.Array(uuidSchema, { maxItems: 50, uniqueItems: true })),
    addAttachmentStage: Type.Optional(attachmentStageSchema),
  },
  { additionalProperties: false },
)

export const startWorkItemBodySchema = Type.Object(
  { version: Type.Integer({ minimum: 1 }) },
  { additionalProperties: false },
)

export const submitVerificationBodySchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    summary: Type.String({ minLength: 1, maxLength: 4_000 }),
    commits: Type.Optional(Type.Array(verificationCommitSchema, { maxItems: 100 })),
    diffStat: Type.Optional(Type.Union([Type.String({ maxLength: 2_000 }), Type.Null()])),
    checks: Type.Optional(Type.Array(verificationCheckSchema, { maxItems: 30 })),
    attachmentIds: Type.Optional(Type.Array(uuidSchema, { maxItems: 50, uniqueItems: true })),
    /** 为 true 时仅沉淀验收记录，不将状态切至待验收（适用于大任务中途留痕）。 */
    draft: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export const reviewWorkItemBodySchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
    note: Type.Optional(Type.Union([Type.String({ maxLength: 2_000 }), Type.Null()])),
  },
  { additionalProperties: false },
)

export const optionalReasonBodySchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    reason: Type.Optional(Type.Union([Type.String({ maxLength: 2_000 }), Type.Null()])),
  },
  { additionalProperties: false },
)

export const linkWorkItemBodySchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    targetItemId: uuidSchema,
  },
  { additionalProperties: false },
)

export const unlinkWorkItemBodySchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
)

export const commentBodySchema = Type.Object(
  { bodyMarkdown: Type.String({ minLength: 1, maxLength: 20_000 }) },
  { additionalProperties: false },
)

export const workItemListResponseSchema = apiResponseSchema(
  Type.Object({
    items: Type.Array(listItemSchema),
    counts: listCountsSchema,
    page: Type.Integer(),
    pageSize: Type.Integer(),
    total: Type.Integer(),
  }),
)

export const workItemResponseSchema = apiResponseSchema(detailSchema)

export const submitVerificationResponseSchema = apiResponseSchema(
  Type.Object({
    item: detailSchema,
    verification: verificationSchema,
    activityId: uuidSchema,
  }),
)

export const commentResponseSchema = apiResponseSchema(commentSchema)
export const commentPageResponseSchema = apiResponseSchema(
  Type.Object({
    items: Type.Array(commentSchema),
    page: Type.Integer(),
    pageSize: Type.Integer(),
    total: Type.Integer(),
  }),
)
export const activityPageResponseSchema = apiResponseSchema(
  Type.Object({
    items: Type.Array(activitySchema),
    page: Type.Integer(),
    pageSize: Type.Integer(),
    total: Type.Integer(),
  }),
)
