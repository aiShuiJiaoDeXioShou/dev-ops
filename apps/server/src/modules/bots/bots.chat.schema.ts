import { Type, type Static } from 'typebox'
import { apiResponseSchema } from '../../platform/http/response.ts'
import { chatRowViewSchema } from './bots.chat.rows.ts'

const uuid = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })
const nullableUuid = Type.Union([uuid, Type.Null()])
const nullableString = Type.Union([Type.String(), Type.Null()])

export const botChatTeamParams = Type.Object({ teamId: uuid })
export const botChatParams = Type.Object({ chatId: uuid })
export const botRunParams = Type.Object({ runId: uuid })

export const botChatListQuery = Type.Object(
  {
    query: Type.Optional(Type.String({ maxLength: 80 })),
    includeArchived: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export const openDmChatBody = Type.Object({ botId: uuid }, { additionalProperties: false })

export const createGroupChatBody = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 100 }),
    instructions: Type.Optional(Type.String({ maxLength: 4_000 })),
    memberUserIds: Type.Optional(Type.Array(uuid, { maxItems: 50, uniqueItems: true })),
    botIds: Type.Array(uuid, { minItems: 1, maxItems: 20, uniqueItems: true }),
    defaultBotId: Type.Optional(nullableUuid),
  },
  { additionalProperties: false },
)

export const updateGroupChatBody = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    instructions: Type.Optional(Type.String({ maxLength: 4_000 })),
    defaultBotId: Type.Optional(nullableUuid),
  },
  { additionalProperties: false, minProperties: 1 },
)

export const chatMemberChangeBody = Type.Object(
  {
    memberKind: Type.Union([Type.Literal('user'), Type.Literal('bot')]),
    memberId: uuid,
  },
  { additionalProperties: false },
)

export const botChatRowsQuery = Type.Object(
  {
    beforeSeq: Type.Optional(Type.Integer({ minimum: 1 })),
    afterUpdatedSeq: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false },
)

export const sendChatMessageBody = Type.Object(
  {
    text: Type.String({ maxLength: 32_000 }),
    attachmentIds: Type.Optional(Type.Array(uuid, { maxItems: 10, uniqueItems: true })),
    mentionBotIds: Type.Optional(Type.Array(uuid, { maxItems: 10, uniqueItems: true })),
    mentionSkillIds: Type.Optional(Type.Array(uuid, { maxItems: 10, uniqueItems: true })),
    promptTemplateId: Type.Optional(uuid),
    clientRequestId: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  },
  { additionalProperties: false },
)

export const botChatMemberViewSchema = Type.Object({
  memberKind: Type.Union([Type.Literal('user'), Type.Literal('bot')]),
  memberId: uuid,
  name: Type.String(),
  avatar: nullableString,
  responsibility: Type.Optional(nullableString),
  botAvailability: Type.Optional(nullableString),
  joinedAt: Type.String(),
})

export const botChatActiveRunSchema = Type.Object({
  id: uuid,
  botId: uuid,
  botName: Type.String(),
  runMode: Type.Union([
    Type.Literal('chat'),
    Type.Literal('subagent'),
    Type.Literal('routine_in_chat'),
    Type.Literal('routine_alongside'),
  ]),
  parentRunId: nullableUuid,
  subagentLabel: nullableString,
  subagentGoal: nullableString,
  routineId: nullableUuid,
  status: Type.Union([Type.Literal('queued'), Type.Literal('running'), Type.Literal('waiting_approval')]),
  startedAt: nullableString,
  createdAt: Type.String(),
})

export const botChatListItemSchema = Type.Object({
  id: uuid,
  teamId: uuid,
  kind: Type.Union([Type.Literal('dm'), Type.Literal('group')]),
  name: Type.String(),
  botId: nullableUuid,
  botName: nullableString,
  botAvatarKey: nullableString,
  botResponsibility: nullableString,
  botAvailability: nullableString,
  generation: Type.Integer({ minimum: 1 }),
  preview: Type.String(),
  lastRowAt: nullableString,
  archivedAt: nullableString,
  pendingApprovalCount: Type.Integer({ minimum: 0 }),
  activeRunCount: Type.Integer({ minimum: 0 }),
  memberCount: Type.Integer({ minimum: 0 }),
  createdAt: Type.String(),
})

export const botChatSkillCandidateSchema = Type.Object({
  id: uuid,
  name: Type.String(),
  identifier: Type.String(),
  summary: Type.String(),
  botIds: Type.Array(uuid),
})

export const botChatDetailSchema = Type.Object({
  id: uuid,
  teamId: uuid,
  kind: Type.Union([Type.Literal('dm'), Type.Literal('group')]),
  name: Type.String(),
  instructions: Type.String(),
  botId: nullableUuid,
  ownerUserId: nullableUuid,
  generation: Type.Integer({ minimum: 1 }),
  lastRowAt: nullableString,
  archivedAt: nullableString,
  createdAt: Type.String(),
  canWrite: Type.Boolean(),
  canManageGroup: Type.Boolean(),
  members: Type.Array(botChatMemberViewSchema),
  activeRuns: Type.Array(botChatActiveRunSchema),
  pendingApprovalCount: Type.Integer({ minimum: 0 }),
  routineCount: Type.Integer({ minimum: 0 }),
  skillCandidates: Type.Array(botChatSkillCandidateSchema),
})

export const botChatListResponse = apiResponseSchema(
  Type.Object({
    items: Type.Array(botChatListItemSchema),
    totalPendingApprovals: Type.Integer({ minimum: 0 }),
  }),
)

export const botChatDetailResponse = apiResponseSchema(botChatDetailSchema)

export const botChatRowsResponse = apiResponseSchema(
  Type.Object({
    items: Type.Array(chatRowViewSchema),
    hasMore: Type.Boolean(),
    latestUpdatedSeq: Type.Integer({ minimum: 0 }),
  }),
)

export const sendChatMessageResponse = apiResponseSchema(
  Type.Object({
    row: chatRowViewSchema,
    enqueuedRunIds: Type.Array(uuid),
  }),
)

export const newContextResponse = apiResponseSchema(
  Type.Object({
    chatId: uuid,
    generation: Type.Integer({ minimum: 1 }),
    dividerRow: chatRowViewSchema,
  }),
)

export const botChatRemoveResponse = apiResponseSchema(
  Type.Object({
    chatId: uuid,
    removed: Type.Literal(true),
  }),
)

export const stopBotRunResponse = apiResponseSchema(
  Type.Object({
    runId: uuid,
    status: Type.String(),
  }),
)

export type BotChatListFilters = Static<typeof botChatListQuery>
export type CreateGroupChatInput = Static<typeof createGroupChatBody>
export type UpdateGroupChatInput = Static<typeof updateGroupChatBody>
export type ChatMemberChangeInput = Static<typeof chatMemberChangeBody>
export type BotChatRowsQuery = Static<typeof botChatRowsQuery>
export type SendChatMessageInput = Static<typeof sendChatMessageBody>
