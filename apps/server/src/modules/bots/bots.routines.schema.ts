import { Type, type Static } from 'typebox'
import { apiResponseSchema } from '../../platform/http/response.ts'

const uuid = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })
const nullableUuid = Type.Union([uuid, Type.Null()])
const nullableString = Type.Union([Type.String(), Type.Null()])

export const botRoutineTeamParams = Type.Object({ teamId: uuid })
export const botRoutineParams = Type.Object({ routineId: uuid })

export const botRoutineTriggerKindSchema = Type.Union([Type.Literal('cron'), Type.Literal('event')])
export const botRoutineEventTypeSchema = Type.Union([
  Type.Literal('pipeline.run.failed'),
  Type.Literal('pipeline.run.succeeded'),
  Type.Literal('bug.created'),
  Type.Literal('requirement.submitted_for_test'),
])
export const botRoutineExecutionModeSchema = Type.Union([Type.Literal('in_chat'), Type.Literal('alongside')])

export const botRoutineListQuery = Type.Object(
  {
    botId: Type.Optional(uuid),
    chatId: Type.Optional(uuid),
  },
  { additionalProperties: false },
)

export const createBotRoutineBody = Type.Object(
  {
    botId: uuid,
    chatId: Type.Optional(uuid),
    name: Type.String({ minLength: 1, maxLength: 100 }),
    prompt: Type.String({ minLength: 1, maxLength: 8_000 }),
    triggerKind: botRoutineTriggerKindSchema,
    cronExpression: Type.Optional(Type.String({ minLength: 5, maxLength: 80 })),
    timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    eventType: Type.Optional(botRoutineEventTypeSchema),
    eventProjectId: Type.Optional(nullableUuid),
    executionMode: Type.Optional(botRoutineExecutionModeSchema),
    enabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export const updateBotRoutineBody = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    prompt: Type.Optional(Type.String({ minLength: 1, maxLength: 8_000 })),
    triggerKind: Type.Optional(botRoutineTriggerKindSchema),
    cronExpression: Type.Optional(nullableString),
    timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    eventType: Type.Optional(Type.Union([botRoutineEventTypeSchema, Type.Null()])),
    eventProjectId: Type.Optional(nullableUuid),
    executionMode: Type.Optional(botRoutineExecutionModeSchema),
    enabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false, minProperties: 1 },
)

export const toggleBotRoutineBody = Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false })

export const botRoutineViewSchema = Type.Object({
  id: uuid,
  teamId: uuid,
  botId: uuid,
  botName: Type.String(),
  chatId: uuid,
  name: Type.String(),
  prompt: Type.String(),
  triggerKind: botRoutineTriggerKindSchema,
  cronExpression: nullableString,
  timezone: Type.String(),
  eventType: Type.Union([botRoutineEventTypeSchema, Type.Null()]),
  eventProjectId: nullableUuid,
  executionMode: botRoutineExecutionModeSchema,
  enabled: Type.Boolean(),
  nextRunAt: nullableString,
  lastRunAt: nullableString,
  lastStatus: nullableString,
  createdBy: uuid,
  createdAt: Type.String(),
  updatedAt: Type.String(),
})

export const botRoutineListResponse = apiResponseSchema(Type.Object({ items: Type.Array(botRoutineViewSchema) }))
export const botRoutineResponse = apiResponseSchema(botRoutineViewSchema)
export const botRoutineRunNowResponse = apiResponseSchema(Type.Object({ routineId: uuid, runId: uuid, chatId: uuid }))
export const botRoutineRemoveResponse = apiResponseSchema(Type.Object({ routineId: uuid, removed: Type.Literal(true) }))

export type BotRoutineEventType = Static<typeof botRoutineEventTypeSchema>
export type BotRoutineExecutionMode = Static<typeof botRoutineExecutionModeSchema>
export type BotRoutineListFilters = Static<typeof botRoutineListQuery>
export type CreateBotRoutineInput = Static<typeof createBotRoutineBody>
export type UpdateBotRoutineInput = Static<typeof updateBotRoutineBody>
export type BotRoutineView = Static<typeof botRoutineViewSchema>
