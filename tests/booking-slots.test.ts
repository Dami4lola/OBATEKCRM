import { describe, expect, it } from 'vitest'
import { computeSlots, weeklyHoursSchema, type HostAvailability, type SlotInput } from '@/lib/booking/slots'

const iso = (ms: number) => new Date(ms).toISOString()
const at = (s: string) => Date.parse(s)

const host: HostAvailability = {
  userId: 'h1',
  timezone: 'America/Toronto',
  weeklyHours: { mon: [['09:00', '11:00']], tue: [['09:00', '10:00']] },
  bufferMinutes: 0,
  dailyCap: 10,
}

function slots(overrides: Partial<SlotInput> = {}): string[] {
  return computeSlots({
    host,
    rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
    busy: [],
    booked: [],
    // Sunday Jan 4 2026, noon in Ottawa
    now: at('2026-01-04T17:00:00Z'),
    from: at('2026-01-04T00:00:00Z'),
    to: at('2026-01-07T00:00:00Z'),
    ...overrides,
  }).map(iso)
}

describe('computeSlots', () => {
  it('offers the opening hours in the host time zone', () => {
    // Monday 9:00-11:00 EST = 14:00-16:00 UTC; Tuesday 9:00-10:00
    expect(slots()).toEqual([
      '2026-01-05T14:00:00.000Z',
      '2026-01-05T14:30:00.000Z',
      '2026-01-05T15:00:00.000Z',
      '2026-01-05T15:30:00.000Z',
      '2026-01-06T14:00:00.000Z',
      '2026-01-06T14:30:00.000Z',
    ])
  })

  it('keeps busy times and the buffer around them free', () => {
    const busy = [{ start: at('2026-01-05T15:00:00Z'), end: at('2026-01-05T15:30:00Z') }]
    expect(slots({ busy }).filter((s) => s.startsWith('2026-01-05'))).toEqual([
      '2026-01-05T14:00:00.000Z',
      '2026-01-05T14:30:00.000Z',
      '2026-01-05T15:30:00.000Z',
    ])
    const withBuffer = computeSlots({
      host: { ...host, bufferMinutes: 15 },
      rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
      busy,
      booked: [],
      now: at('2026-01-04T17:00:00Z'),
      from: at('2026-01-05T00:00:00Z'),
      to: at('2026-01-05T23:00:00Z'),
    }).map(iso)
    // 14:30 ends at 15:00 but needs 15 minutes before the busy time; 15:30 needs 15 after
    expect(withBuffer).toEqual(['2026-01-05T14:00:00.000Z'])
  })

  it('treats touching edges as free', () => {
    const busy = [{ start: at('2026-01-05T14:30:00Z'), end: at('2026-01-05T15:00:00Z') }]
    expect(slots({ busy })).toContain('2026-01-05T14:00:00.000Z')
    expect(slots({ busy })).toContain('2026-01-05T15:00:00.000Z')
    expect(slots({ busy })).not.toContain('2026-01-05T14:30:00.000Z')
  })

  it('applies minimum notice and days ahead', () => {
    const now = at('2026-01-05T14:10:00Z')
    expect(
      slots({ now, rules: { slotMinutes: 30, minNoticeMinutes: 60, maxDaysAhead: 60 } }).filter((s) =>
        s.startsWith('2026-01-05')
      )
    ).toEqual(['2026-01-05T15:30:00.000Z'])
    expect(slots({ now, rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 1 } })).toEqual([
      '2026-01-05T14:30:00.000Z',
      '2026-01-05T15:00:00.000Z',
      '2026-01-05T15:30:00.000Z',
      '2026-01-06T14:00:00.000Z',
    ])
  })

  it('stops offering a day once the daily cap is booked', () => {
    const booked = [at('2026-01-05T19:00:00Z'), at('2026-01-05T20:00:00Z')]
    const capped = computeSlots({
      host: { ...host, dailyCap: 2 },
      rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
      busy: [],
      booked,
      now: at('2026-01-04T17:00:00Z'),
      from: at('2026-01-04T00:00:00Z'),
      to: at('2026-01-07T00:00:00Z'),
    }).map(iso)
    expect(capped.some((s) => s.startsWith('2026-01-05'))).toBe(false)
    expect(capped.some((s) => s.startsWith('2026-01-06'))).toBe(true)
  })

  it('counts the cap by the host day, not the UTC day', () => {
    // 21:00 Monday in Ottawa is 02:00 Tuesday UTC: still Monday's cap
    const capped = computeSlots({
      host: { ...host, dailyCap: 1 },
      rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
      busy: [],
      booked: [at('2026-01-06T02:00:00Z')],
      now: at('2026-01-04T17:00:00Z'),
      from: at('2026-01-04T00:00:00Z'),
      to: at('2026-01-07T00:00:00Z'),
    }).map(iso)
    expect(capped.some((s) => s.startsWith('2026-01-05'))).toBe(false)
    expect(capped.some((s) => s.startsWith('2026-01-06'))).toBe(true)
  })

  it('keeps 9:00 at 9:00 across the spring change (Mar 8 2026)', () => {
    const run = (from: string, to: string) =>
      computeSlots({
        host: { ...host, weeklyHours: { mon: [['09:00', '09:30']] } },
        rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
        busy: [],
        booked: [],
        now: at('2026-02-25T00:00:00Z'),
        from: at(from),
        to: at(to),
      }).map(iso)
    expect(run('2026-03-01T00:00:00Z', '2026-03-10T23:00:00Z')).toEqual([
      '2026-03-02T14:00:00.000Z', // EST
      '2026-03-09T13:00:00.000Z', // EDT
    ])
  })

  it('keeps 9:00 at 9:00 across the autumn change (Nov 1 2026)', () => {
    const result = computeSlots({
      host: { ...host, weeklyHours: { mon: [['09:00', '09:30']] } },
      rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
      busy: [],
      booked: [],
      now: at('2026-10-20T00:00:00Z'),
      from: at('2026-10-25T00:00:00Z'),
      to: at('2026-11-03T23:00:00Z'),
    }).map(iso)
    expect(result).toEqual(['2026-10-26T13:00:00.000Z', '2026-11-02T14:00:00.000Z'])
  })

  it('uses each host own time zone', () => {
    const vancouver = computeSlots({
      host: { ...host, timezone: 'America/Vancouver', weeklyHours: { mon: [['09:00', '09:30']] } },
      rules: { slotMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60 },
      busy: [],
      booked: [],
      now: at('2026-01-04T17:00:00Z'),
      from: at('2026-01-04T00:00:00Z'),
      to: at('2026-01-07T00:00:00Z'),
    }).map(iso)
    expect(vancouver).toEqual(['2026-01-05T17:00:00.000Z'])
  })

  it('returns a single slot when from and to are that slot', () => {
    const t = at('2026-01-05T14:30:00Z')
    expect(slots({ from: t, to: t })).toEqual(['2026-01-05T14:30:00.000Z'])
    expect(slots({ from: t + 60_000, to: t + 60_000 })).toEqual([])
  })
})

describe('weeklyHoursSchema', () => {
  it('accepts ranges and refuses bad ones', () => {
    expect(weeklyHoursSchema.safeParse({ mon: [['09:00', '12:00'], ['13:00', '17:00']] }).success).toBe(true)
    expect(weeklyHoursSchema.safeParse({ mon: [['12:00', '09:00']] }).success).toBe(false)
    expect(weeklyHoursSchema.safeParse({ mon: [['9:00', '12:00']] }).success).toBe(false)
    expect(weeklyHoursSchema.safeParse({ funday: [['09:00', '12:00']] }).success).toBe(false)
  })
})
