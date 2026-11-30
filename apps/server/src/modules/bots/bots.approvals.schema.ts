import { Type, type Static } from 'typebox'
import { apiResponseSchema } from '../../platform/http/response.ts'

const uuid = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })
const nullableUuid = Type.Union([uuid, Type.Null()])
const nullableString = Type.Union([Type.String(), Type.Null()])

export const botApprovalTeamParams = Type.Object({ teamId: uuid })
export const botApprovalParams = Type.Object({ approvalId: uuid })
export const botPolicyParams = Type.Object({ botId: uuid })

export const botApprovalStatusSchema = Type.Union([
  Type.Literal('pending'),
  Type.Literal('approved'),
  Type.Literal('always_allowed'),
  Type.Literal('rejected'),
  Type.Literal('expired'),
  Type.Literal('cancelled'),
])

export const botApprovalListQuery = Type.Object(
  {
    status: Type.Optional(botApprovalStatusSchema),
    chatId: Type.Optional(uuid),
    botId: Type.Optional(uuid),
  },
  { additionalProperties: false },
)

export const decideBotApprovalBody = Type.Object(
  {
    decision: Type.Union([Type.Literal('approve'), Type.Literal('always_allow'), Type.Literal('reject')]),
    note: Type.Optional(Type.String({ maxLength: 300 })),
  },
  { additionalProperties: false },
)

export const removeBotToolPolicyBody = Type.Object(
  {
    toolName: Type.String({ minLength: 1, maxLength: 100 }),
  },
  { additionalProperties: false },
)

export const botApprovalViewSchema = Type.Object({
  id: uuid,
  teamId: uuid,
  chatId: uuid,
  runId: uuid,
  rowId: uuid,
  botId: uuid,
  botName: Type.String(),
  triggerUserId: uuid,
  toolName: Type.String(),
  toolDomain: Type.String(),
  summary: Type.String(),
  args: Type.Unknown(),
  status: botApprovalStatusSchema,
  decidedBy: nullableUuid,
  decidedByName: nullableString,
  decidedAt: nullableString,
  decisionNote: nullableString,
  expiresAt: Type.String(),
  createdAt: Type.String(),
})

export const botToolPolicyViewSchema = Type.Object({
  id: uuid,
  botId: uuid,
  toolName: Type.String(),
  effect: Type.Union([Type.Literal('allow'), Type.Literal('deny')]),
  createdBy: uuid,
  createdAt: Type.String(),
})

export const botApprovalListResponse = apiResponseSchema(Type.Object({ items: Type.Array(botApprovalViewSchema) }))
export const botApprovalResponse = apiResponseSchema(botApprovalViewSchema)
export const botToolPolicyListResponse = apiResponseSchema(Type.Object({ items: Type.Array(botToolPolicyViewSchema) }))
export const botToolPolicyRemoveResponse = apiResponseSchema(
  Type.Object({ botId: uuid, toolName: Type.String(), removed: Type.Literal(true) }),
)

export type BotApprovalListFilters = Static<typeof botApprovalListQuery>
export type DecideBotApprovalInput = Static<typeof decideBotApprovalBody>
export type BotApprovalView = Static<typeof botApprovalViewSchema>
