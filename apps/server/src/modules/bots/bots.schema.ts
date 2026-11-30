import { Type, type Static } from 'typebox'
import { apiResponseSchema } from '../../platform/http/response.ts'
import { botSkillVersionSchema } from './bots.skills.ts'

const uuid = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })
const version = Type.Integer({ minimum: 1 })
const name = Type.String({ minLength: 1, maxLength: 60 })
const responsibility = Type.String({ minLength: 1, maxLength: 4_000 })
const instructions = Type.String({ maxLength: 16_000 })
const skillIds = Type.Array(uuid, { maxItems: 50, uniqueItems: true })
const dateTime = Type.String()
const nullableId = Type.Union([uuid, Type.Null()])

export const botThinkingLevelSchema = Type.Union([
  Type.Literal('off'),
  Type.Literal('minimal'),
  Type.Literal('low'),
  Type.Literal('medium'),
  Type.Literal('high'),
  Type.Literal('xhigh'),
])

export const botApprovalModeSchema = Type.Union([Type.Literal('ask'), Type.Literal('never')])

export const botPlatformDomainSchema = Type.Union([
  Type.Literal('projects'),
  Type.Literal('requirements'),
  Type.Literal('bugs'),
  Type.Literal('code'),
  Type.Literal('pipeline'),
  Type.Literal('delivery'),
  Type.Literal('knowledge'),
])

export const botEnabledDomainsSchema = Type.Array(botPlatformDomainSchema, { maxItems: 7 })

const modelBinding = Type.Object(
  { connectionId: uuid, modelId: Type.String({ minLength: 1, maxLength: 200 }) },
  { additionalProperties: false },
)

export const botTeamParams = Type.Object({ teamId: uuid })
export const botParams = Type.Object({ botId: uuid })
export const botCursorQuery = Type.Object({ cursor: Type.Optional(uuid) }, { additionalProperties: false })
export const botListQuery = Type.Object(
  {
    query: Type.Optional(Type.String({ maxLength: 60 })),
    ownerUserId: Type.Optional(uuid),
    cursor: Type.Optional(uuid),
  },
  { additionalProperties: false },
)

export const createBotBody = Type.Object(
  {
    name,
    responsibility,
    ownerUserId: uuid,
    avatarKey: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    instructions: Type.Optional(instructions),
    thinkingLevel: Type.Optional(botThinkingLevelSchema),
    approvalMode: Type.Optional(botApprovalModeSchema),
    enabledDomains: Type.Optional(botEnabledDomainsSchema),
    skillIds: Type.Optional(skillIds),
    modelBinding: Type.Optional(modelBinding),
  },
  { additionalProperties: false },
)

export const updateBotBody = Type.Object(
  {
    configVersion: version,
    name,
    responsibility,
    ownerUserId: uuid,
    avatarKey: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 240 }), Type.Null()])),
    instructions: Type.Optional(instructions),
    thinkingLevel: Type.Optional(botThinkingLevelSchema),
    approvalMode: Type.Optional(botApprovalModeSchema),
    enabledDomains: Type.Optional(botEnabledDomainsSchema),
    skillIds: Type.Optional(skillIds),
  },
  { additionalProperties: false },
)

export const botVersionBody = Type.Object({ configVersion: version }, { additionalProperties: false })
export const bindBotModelBody = Type.Object(
  {
    configVersion: version,
    ...modelBinding.properties,
  },
  { additionalProperties: false },
)

const botAvailabilitySchema = Type.Union([
  Type.Literal('available'),
  Type.Literal('disabled'),
  Type.Literal('model_unbound'),
  Type.Literal('model_unavailable'),
  Type.Literal('worker_offline'),
])

export const botViewSchema = Type.Object({
  id: uuid,
  teamId: uuid,
  name: Type.String(),
  responsibility: Type.String(),
  instructions: Type.String(),
  avatarKey: Type.Union([Type.String(), Type.Null()]),
  ownerUserId: uuid,
  ownerName: Type.Union([Type.String(), Type.Null()]),
  status: Type.Union([Type.Literal('enabled'), Type.Literal('disabled')]),
  availability: botAvailabilitySchema,
  configVersion: version,
  thinkingLevel: botThinkingLevelSchema,
  approvalMode: botApprovalModeSchema,
  enabledDomains: botEnabledDomainsSchema,
  skillIds: Type.Array(uuid),
  modelConnectionId: nullableId,
  modelId: Type.Union([Type.String(), Type.Null()]),
  connectionName: Type.Union([Type.String(), Type.Null()]),
  updatedAt: dateTime,
  lastActiveAt: Type.Union([dateTime, Type.Null()]),
})

export const botRunSummarySchema = Type.Object({
  id: uuid,
  chatId: uuid,
  runMode: Type.Union([
    Type.Literal('chat'),
    Type.Literal('subagent'),
    Type.Literal('routine_in_chat'),
    Type.Literal('routine_alongside'),
  ]),
  subagentLabel: Type.Union([Type.String(), Type.Null()]),
  routineId: nullableId,
  status: Type.Union([
    Type.Literal('queued'),
    Type.Literal('running'),
    Type.Literal('waiting_approval'),
    Type.Literal('succeeded'),
    Type.Literal('failed'),
    Type.Literal('stopped'),
  ]),
  skillVersions: Type.Union([Type.Array(botSkillVersionSchema), Type.Null()]),
  failureKind: Type.Union([Type.String(), Type.Null()]),
  failureMessage: Type.Union([Type.String(), Type.Null()]),
  turns: Type.Integer({ minimum: 0 }),
  createdAt: dateTime,
  finishedAt: Type.Union([dateTime, Type.Null()]),
})

export const botResponse = apiResponseSchema(botViewSchema)
export const botRemoveResponse = apiResponseSchema(Type.Object({ botId: uuid, removed: Type.Literal(true) }))
export const botListResponse = apiResponseSchema(
  Type.Object({
    items: Type.Array(botViewSchema),
    nextCursor: nullableId,
  }),
)
export const botRunsResponse = apiResponseSchema(
  Type.Object({
    items: Type.Array(botRunSummarySchema),
    nextCursor: nullableId,
  }),
)

export type BotThinkingLevel = Static<typeof botThinkingLevelSchema>
export type BotApprovalMode = Static<typeof botApprovalModeSchema>
export type BotPlatformDomain = Static<typeof botPlatformDomainSchema>
export type BotView = Static<typeof botViewSchema>
export type BotRunSummary = Static<typeof botRunSummarySchema>
export type CreateBotInput = Static<typeof createBotBody>
export type UpdateBotInput = Static<typeof updateBotBody>
export type BindBotModelInput = Static<typeof bindBotModelBody>
export type BotListFilters = Static<typeof botListQuery>
