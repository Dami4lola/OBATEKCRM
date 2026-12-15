import { TZDate } from '@date-fns/tz'
import { z } from 'zod'

// Free times for booking a call (027_booking.sql, OUTREACH_PLAN.md
// "Booking calls"). Pure: the caller fetches the host's busy times from
// Outlook and their booked calls from the CRM. Times are epoch
// milliseconds; opening hours are wall-clock times in the host's own time
// zone, so a 9:00 start stays 9:00 across daylight-saving changes.

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export type Weekday = (typeof WEEKDAYS)[number]

const TIME = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/

export function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h! * 60 + m!
}

const rangeSchema = z
  .tuple([z.string().regex(TIME, 'Use HH:MM'), z.string().regex(TIME, 'Use HH:MM')])
  .refine(([from, to]) => minutesOf(from) < minutesOf(to), 'A range must end after it starts')

export const weeklyHoursSchema = z.partialRecord(z.enum(WEEKDAYS), z.array(rangeSchema).max(4))
export type WeeklyHours = z.infer<typeof weeklyHoursSchema>

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

export interface HostAvailability {
  userId: string
  timezone: string
  weeklyHours: WeeklyHours
  // Kept free before and after every busy time
  bufferMinutes: number
  // Most booked calls in one of the host's days
  dailyCap: number
}

export interface SlotRules {
  slotMinutes: number
  // How soon the first slot may start
  minNoticeMinutes: number
  maxDaysAhead: number
}

export interface Interval {
  start: number
  end: number
}

export interface SlotInput {
  host: HostAvailability
  rules: SlotRules
  // From Outlook and the CRM's booked calls
  busy: Interval[]
  // Start times of the host's booked calls, for the daily cap
  booked: number[]
  now: number
  // Slot starts from `from` to `to`, both included
  from: number
  to: number
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

function dayKey(ms: number, zone: string): string {
  const d = new TZDate(ms, zone)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

// One instant for a wall-clock time on a day in a zone
function wallTime(year: number, month: number, day: number, minutes: number, zone: string): number {
  return new TZDate(year, month, day, Math.floor(minutes / 60), minutes % 60, zone).getTime()
}

export function computeSlots({ host, rules, busy, booked, now, from, to }: SlotInput): number[] {
  const slot = rules.slotMinutes * MINUTE
  const buffer = host.bufferMinutes * MINUTE
  const earliest = Math.max(from, now + rules.minNoticeMinutes * MINUTE)
  const latest = Math.min(to, now + rules.maxDaysAhead * DAY)
  if (latest < earliest || slot <= 0) return []

  const bookedPerDay = new Map<string, number>()
  for (const start of booked) {
    const key = dayKey(start, host.timezone)
    bookedPerDay.set(key, (bookedPerDay.get(key) ?? 0) + 1)
  }

  const first = new TZDate(earliest, host.timezone)
  const days = Math.ceil((latest - earliest) / DAY) + 2
  const slots: number[] = []

  for (let i = -1; i < days; i++) {
    // Noon, so the day is right whatever daylight saving does
    const date = new TZDate(first.getFullYear(), first.getMonth(), first.getDate() + i, 12, 0, host.timezone)
    const ranges = host.weeklyHours[WEEKDAYS[date.getDay()]!] ?? []
    if (ranges.length === 0) continue
    if ((bookedPerDay.get(dayKey(date.getTime(), host.timezone)) ?? 0) >= host.dailyCap) continue

    for (const [open, close] of ranges) {
      const start = wallTime(date.getFullYear(), date.getMonth(), date.getDate(), minutesOf(open), host.timezone)
      const end = wallTime(date.getFullYear(), date.getMonth(), date.getDate(), minutesOf(close), host.timezone)
      for (let t = start; t + slot <= end; t += slot) {
        if (t < earliest || t > latest) continue
        const clash = busy.some((b) => t < b.end + buffer && t + slot + buffer > b.start)
        if (!clash) slots.push(t)
      }
    }
  }

  return [...new Set(slots)].sort((a, b) => a - b)
}
