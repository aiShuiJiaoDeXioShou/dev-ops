import { ERROR_CODES } from '../../platform/http/error-codes.ts'
import { ApiError } from '../../platform/http/errors.ts'

interface CronField {
  values: Set<number>
  wildcard: boolean
}

export interface ParsedCron {
  minute: CronField
  hour: CronField
  dayOfMonth: CronField
  month: CronField
  dayOfWeek: CronField
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

function parseField(raw: string, min: number, max: number, normalizeSeven = false): CronField {
  const token = raw.trim()
  if (!token) throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, 'Cron 表达式字段不能为空')
  const values = new Set<number>()
  const wildcard = token === '*'

  for (const segment of token.split(',')) {
    const part = segment.trim()
    if (!part) throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 片段不合法：${raw}`)
    const [rangePart, stepPart, extra] = part.split('/')
    if (extra !== undefined || !rangePart) {
      throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 步长格式不合法：${part}`)
    }
    const step = stepPart === undefined ? 1 : Number.parseInt(stepPart, 10)
    if (!Number.isInteger(step) || step <= 0 || (stepPart !== undefined && String(step) !== stepPart)) {
      throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 步长必须为正整数：${part}`)
    }

    let start = min
    let end = max
    if (rangePart !== '*') {
      const bounds = rangePart.split('-')
      if (bounds.length === 1) {
        const single = Number.parseInt(bounds[0] ?? '', 10)
        if (!Number.isInteger(single) || String(single) !== bounds[0]) {
          throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 数值不合法：${part}`)
        }
        start = single
        end = stepPart === undefined ? single : max
      } else if (bounds.length === 2) {
        start = Number.parseInt(bounds[0] ?? '', 10)
        end = Number.parseInt(bounds[1] ?? '', 10)
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          String(start) !== bounds[0] ||
          String(end) !== bounds[1]
        ) {
          throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 区间不合法：${part}`)
        }
      } else {
        throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 区间格式不合法：${part}`)
      }
    }

    const upperLimit = normalizeSeven ? 7 : max
    if (start < min || end > upperLimit || start > end) {
      throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 数值越界：${part}`)
    }
    for (let current = start; current <= end; current += step) {
      values.add(normalizeSeven && current === 7 ? 0 : current)
    }
  }

  if (values.size === 0) throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `Cron 字段无有效取值：${raw}`)
  return { values, wildcard }
}

/**
 * 校验并解析 5 段标准 Cron 表达式（分 时 日 月 周）。
 * @param expression 5 段空格分隔的 Cron 字符串，例如 `0 9 * * 1-5`。
 * @returns 解析后的字段集合。
 * @throws 表达式段数错误或取值越界时抛出 BOT_ROUTINE_INVALID。
 */
export function parseCronExpression(expression: string): ParsedCron {
  const parts = expression.trim().split(/\s+/u)
  if (parts.length !== 5) {
    throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, 'Cron 表达式必须为 5 段（分 时 日 月 周）')
  }
  return {
    minute: parseField(parts[0] ?? '', 0, 59),
    hour: parseField(parts[1] ?? '', 0, 23),
    dayOfMonth: parseField(parts[2] ?? '', 1, 31),
    month: parseField(parts[3] ?? '', 1, 12),
    dayOfWeek: parseField(parts[4] ?? '', 0, 6, true),
  }
}

/**
 * 校验 IANA 时区名称（例如 Asia/Shanghai、UTC）。
 * @param timezone 时区标识符。
 * @returns 规范化后的时区字符串。
 * @throws 时区不合法时抛出 BOT_ROUTINE_INVALID。
 */
export function validateTimezone(timezone: string): string {
  const trimmed = timezone.trim()
  if (!trimmed) throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, '时区不能为空')
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return trimmed
  } catch {
    throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, `不支持的时区：${trimmed}`)
  }
}

function zonedDateParts(date: Date, formatter: Intl.DateTimeFormat) {
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let weekday = 0
  for (const part of formatter.formatToParts(date)) {
    if (part.type === 'month') month = Number.parseInt(part.value, 10)
    else if (part.type === 'day') day = Number.parseInt(part.value, 10)
    else if (part.type === 'hour') hour = Number.parseInt(part.value, 10) % 24
    else if (part.type === 'minute') minute = Number.parseInt(part.value, 10)
    else if (part.type === 'weekday') weekday = WEEKDAY_MAP[part.value] ?? 0
  }
  return { month, day, hour, minute, weekday }
}

/**
 * 计算指定 Cron 与时区在给定时间之后的下一次触发时刻（最多向后搜索 366 天）。
 * @param expression 5 段标准 Cron 表达式。
 * @param timezone IANA 时区。
 * @param after 起始参考时间，默认当前时间。
 * @returns 下一次触发时间。
 * @throws Cron 或时区不合法，或一年内无匹配日期时抛出 BOT_ROUTINE_INVALID。
 */
export function computeNextCronRun(expression: string, timezone: string, after: Date = new Date()): Date {
  const parsed = parseCronExpression(expression)
  const tz = validateTimezone(timezone)
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  })

  // 从下一整分钟开始步进扫描；当月份、日期或小时不匹配时直接整段跳跃，保证微秒级计算。
  let cursorMs = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000
  const maxMs = after.getTime() + 366 * 24 * 60 * 60_000

  for (let steps = 0; steps < 600_000 && cursorMs <= maxMs; steps++) {
    const candidate = new Date(cursorMs)
    const parts = zonedDateParts(candidate, formatter)

    if (!parsed.month.values.has(parts.month)) {
      cursorMs += 24 * 60 * 60_000
      continue
    }

    const domMatch = parsed.dayOfMonth.values.has(parts.day)
    const dowMatch = parsed.dayOfWeek.values.has(parts.weekday)
    const dayMatches =
      parsed.dayOfMonth.wildcard && parsed.dayOfWeek.wildcard
        ? true
        : parsed.dayOfMonth.wildcard
          ? dowMatch
          : parsed.dayOfWeek.wildcard
            ? domMatch
            : domMatch || dowMatch

    if (!dayMatches) {
      cursorMs += 60 * 60_000
      continue
    }

    if (!parsed.hour.values.has(parts.hour)) {
      cursorMs += (60 - parts.minute) * 60_000
      continue
    }

    if (!parsed.minute.values.has(parts.minute)) {
      cursorMs += 60_000
      continue
    }

    return candidate
  }

  throw new ApiError(ERROR_CODES.BOT_ROUTINE_INVALID, '该 Cron 表达式在未来一年内没有有效触发时间')
}
