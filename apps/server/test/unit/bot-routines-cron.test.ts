import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeNextCronRun, parseCronExpression, validateTimezone } from '../../src/modules/bots/bots.routines.cron.ts'
import { ApiError } from '../../src/platform/http/errors.ts'

test('Cron 解析支持步长、范围、列表及周日 7 归一化，拒绝非法输入', () => {
  const parsed = parseCronExpression('*/15 9-17 1,15 * 1-5,7')
  assert.deepEqual(
    [...parsed.minute.values].sort((a, b) => a - b),
    [0, 15, 30, 45],
  )
  assert.deepEqual(
    [...parsed.hour.values].sort((a, b) => a - b),
    [9, 10, 11, 12, 13, 14, 15, 16, 17],
  )
  assert.deepEqual(
    [...parsed.dayOfMonth.values].sort((a, b) => a - b),
    [1, 15],
  )
  assert.equal(parsed.month.wildcard, true)
  assert.equal(parsed.dayOfWeek.values.has(0), true)
  assert.equal(parsed.dayOfWeek.values.has(7), false)

  for (const invalid of [
    '0 9 * *',
    '0 9 * * * *',
    '60 * * * *',
    '* 24 * * *',
    '*/0 * * * *',
    'abc * * * *',
    '5-2 * * * *',
  ]) {
    assert.throws(
      () => parseCronExpression(invalid),
      (error) => error instanceof ApiError && error.code === 'BOT_ROUTINE_INVALID',
      `应拒绝非法表达式：${invalid}`,
    )
  }
})

test('时区校验接受标准 IANA 时区并拒绝非法名称', () => {
  assert.equal(validateTimezone(' Asia/Shanghai '), 'Asia/Shanghai')
  assert.equal(validateTimezone('UTC'), 'UTC')
  assert.throws(
    () => validateTimezone('Mars/Olympus'),
    (error) => error instanceof ApiError && error.code === 'BOT_ROUTINE_INVALID',
  )
  assert.throws(
    () => validateTimezone('   '),
    (error) => error instanceof ApiError && error.code === 'BOT_ROUTINE_INVALID',
  )
})

test('computeNextCronRun 按指定时区准确计算下一次触发时刻', () => {
  // 2026-11-30 是周一；UTC 00:30 对应 Asia/Shanghai 08:30，下一次 09:00 应为 UTC 01:00。
  const base = new Date('2026-11-30T00:30:00.000Z')
  const nextShanghai = computeNextCronRun('0 9 * * 1-5', 'Asia/Shanghai', base)
  assert.equal(nextShanghai.toISOString(), '2026-11-30T01:00:00.000Z')

  // UTC 09:00 恰好在 base 之后当天触发。
  const nextUtc = computeNextCronRun('0 9 * * 1-5', 'UTC', base)
  assert.equal(nextUtc.toISOString(), '2026-11-30T09:00:00.000Z')

  // 若基准时间为周五 Asia/Shanghai 10:00（UTC 02:00），工作日早 9 点应跳到下周一 09:00（UTC 01:00）。
  const fridayMorning = new Date('2026-12-04T02:00:00.000Z')
  const nextMonday = computeNextCronRun('0 9 * * 1-5', 'Asia/Shanghai', fridayMorning)
  assert.equal(nextMonday.toISOString(), '2026-12-07T01:00:00.000Z')
})
