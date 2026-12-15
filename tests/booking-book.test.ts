import { beforeEach, describe, expect, it } from 'vitest'
import {
  bookMeeting,
  cancelMeeting,
  clearBusyCache,
  listSlots,
  type BookingDeps,
  type BookingSettings,
  type BookingStore,
  type BookRequest,
  type HostRecord,
  type InsertResult,
  type NewMeetingRow,
} from '@/lib/booking/book'
import type { Interval } from '@/lib/booking/slots'
import { CalendarError, type CalendarApi, type NewCalendarEvent } from '@/lib/booking/types'

const at = (s: string) => Date.parse(s)
// Monday Jan 5 2026, 10:00 in Ottawa
const TEN = at('2026-01-05T15:00:00Z')
const NOW = at('2026-01-02T15:00:00Z')

function host(userId: string, extra: Partial<HostRecord> = {}): HostRecord {
  return {
    userId,
    name: `Host ${userId}`,
    timezone: 'America/Toronto',
    weeklyHours: { mon: [['09:00', '17:00']] },
    bufferMinutes: 15,
    dailyCap: 5,
    takesWebsiteCalls: true,
    ...extra,
  }
}

interface Row extends NewMeetingRow {
  id: string
  status: 'booked' | 'cancelled'
  outlook_event_id: string | null
}

// An in-memory store whose insert refuses overlaps like meetings_no_overlap
class FakeStore implements BookingStore {
  settingsValue: BookingSettings = { websiteEnabled: true, slotMinutes: 30, minNoticeHours: 24, maxDaysAhead: 21 }
  hostList: HostRecord[] = []
  rows: Row[] = []
  activities: { leadId: string; title: string }[] = []
  leads = new Map<string, string>() // email -> lead id
  assigned = new Map<string, string>()
  load = new Map<string, { count: number; last: number }>()
  // Next inserts fail with these codes before the real check
  forcedInsertCodes: ('overlap' | 'deadlock' | 'denied')[] = []
  inserts = 0
  private nextId = 1

  async settings() {
    return this.settingsValue
  }
  async hosts(ids?: string[]) {
    return this.hostList.filter((h) => !ids || ids.includes(h.userId))
  }
  async bookedCalls(hostIds: string[], from: number, to: number) {
    return this.rows
      .filter((r) => r.status === 'booked' && hostIds.includes(r.host_id))
      .map((r) => ({ hostId: r.host_id, start: at(r.meeting_date), blockedUntil: at(r.blocked_until) }))
      .filter((b) => b.start >= from && b.start < to)
  }
  async callLoad() {
    return this.load
  }
  async recordWebsiteLead(lead: { email: string }) {
    const known = this.leads.get(lead.email)
    if (known) return known
    const id = `lead-${this.leads.size + 1}`
    this.leads.set(lead.email, id)
    return id
  }
  async assignLeadIfUnowned(leadId: string, hostId: string) {
    if (!this.assigned.has(leadId)) this.assigned.set(leadId, hostId)
  }
  async insertMeeting(row: NewMeetingRow): Promise<InsertResult> {
    this.inserts++
    const forced = this.forcedInsertCodes.shift()
    if (forced) return { ok: false, code: forced }
    const start = at(row.meeting_date)
    const until = at(row.blocked_until)
    const clash = this.rows.some(
      (r) => r.status === 'booked' && r.host_id === row.host_id && at(r.meeting_date) < until && at(r.blocked_until) > start
    )
    if (clash) return { ok: false, code: 'overlap' }
    const id = `m${this.nextId++}`
    this.rows.push({ ...row, id, status: 'booked', outlook_event_id: null })
    return { ok: true, id }
  }
  async conflictingCalls(hostId: string, start: number, blockedUntil: number) {
    return this.rows
      .filter(
        (r) =>
          r.status === 'booked' && r.host_id === hostId && at(r.meeting_date) < blockedUntil && at(r.blocked_until) > start
      )
      .map((r) => ({ id: r.id, outlookEventId: r.outlook_event_id }))
  }
  async markCancelled(id: string) {
    this.rows.find((r) => r.id === id)!.status = 'cancelled'
  }
  async deleteMeeting(id: string) {
    this.rows = this.rows.filter((r) => r.id !== id)
  }
  async saveEvent(id: string, eventId: string) {
    this.rows.find((r) => r.id === id)!.outlook_event_id = eventId
  }
  async addActivity(leadId: string, title: string) {
    this.activities.push({ leadId, title })
  }
  async meeting(id: string) {
    const r = this.rows.find((row) => row.id === id)
    if (!r) return null
    return { id: r.id, leadId: r.lead_id, hostId: r.host_id, status: r.status, start: at(r.meeting_date), outlookEventId: r.outlook_event_id }
  }
  async upcomingWebsiteCall() {
    return null
  }
}

class FakeCalendar implements CalendarApi {
  busyTimes = new Map<string, Interval[]>()
  events: (NewCalendarEvent & { hostId: string; id: string })[] = []
  cancelled: string[] = []
  deadEvents = new Set<string>()
  failCreate = false
  busyCalls = 0

  async busy(hostId: string) {
    this.busyCalls++
    return this.busyTimes.get(hostId) ?? []
  }
  async createEvent(hostId: string, event: NewCalendarEvent) {
    if (this.failCreate) throw new CalendarError('Graph is down')
    const id = `evt-${this.events.length + 1}`
    this.events.push({ ...event, hostId, id })
    return { id, joinUrl: `https://teams.example/${id}` }
  }
  async cancelEvent(_hostId: string, eventId: string) {
    this.cancelled.push(eventId)
  }
  async eventIsLive(_hostId: string, eventId: string) {
    return !this.deadEvents.has(eventId)
  }
}

let store: FakeStore
let calendar: FakeCalendar
let deps: BookingDeps

function teamRequest(extra: Partial<BookRequest> = {}): BookRequest {
  return {
    host: 'a',
    start: TEN,
    source: 'setter',
    bookedBy: 'setter-1',
    bookedByName: 'Sam Setter',
    attendee: { name: 'Pat Client', email: 'pat@example.test', role: 'decision_maker' },
    title: 'Discovery call',
    leadId: 'lead-x',
    ...extra,
  }
}

function websiteRequest(email = 'visitor@example.test', extra: Partial<BookRequest> = {}): BookRequest {
  return {
    host: 'auto',
    start: TEN,
    source: 'website',
    bookedBy: null,
    attendee: { name: 'Visitor', email },
    title: 'OBATEK diagnostic call: Visitor Co',
    websiteLead: { name: 'Visitor', email, company: 'Visitor Co', phone: null, website: null, message: 'Hello there', page: '/' },
    inviteMessage: 'Hello there',
    ...extra,
  }
}

beforeEach(() => {
  clearBusyCache()
  store = new FakeStore()
  store.hostList = [host('a'), host('b')]
  calendar = new FakeCalendar()
  deps = { store, calendar, now: () => NOW }
})

describe('bookMeeting: double bookings', () => {
  it('books a free time, then refuses the same host and time to a second setter', async () => {
    const first = await bookMeeting(deps, teamRequest())
    expect(first).toMatchObject({ ok: true, hostId: 'a', joinUrl: 'https://teams.example/evt-1' })

    const second = await bookMeeting(deps, teamRequest({ bookedBy: 'setter-2' }))
    expect(second).toMatchObject({ ok: false, reason: 'slot_taken' })
    expect(store.rows.filter((r) => r.status === 'booked')).toHaveLength(1)
    expect(calendar.events).toHaveLength(1)
  })

  it('refuses when the database wins the race after the calendar check passed', async () => {
    // Both setters passed the free check; the other's insert landed first
    store.forcedInsertCodes = ['overlap']
    const result = await bookMeeting(deps, teamRequest())
    expect(result).toMatchObject({ ok: false, reason: 'slot_taken' })
    expect(calendar.events).toHaveLength(0)
  })

  it('treats a deadlock between two inserts as a collision and tries once more', async () => {
    store.forcedInsertCodes = ['deadlock']
    const result = await bookMeeting(deps, teamRequest())
    expect(result.ok).toBe(true)
    expect(store.inserts).toBe(2)
  })

  it('reports a deadlock followed by an overlap as taken', async () => {
    store.forcedInsertCodes = ['deadlock', 'overlap']
    expect(await bookMeeting(deps, teamRequest())).toMatchObject({ ok: false, reason: 'slot_taken' })
  })

  it('never offers a time that is busy in Outlook', async () => {
    calendar.busyTimes.set('a', [{ start: TEN, end: TEN + 30 * 60_000 }])
    expect(await bookMeeting(deps, teamRequest())).toMatchObject({ ok: false, reason: 'slot_taken' })
    expect(store.inserts).toBe(0)
  })

  it('keeps the buffer after another booking', async () => {
    await bookMeeting(deps, teamRequest())
    // 10:30 is inside the 15-minute buffer after the 10:00 call
    const tooSoon = await bookMeeting(deps, teamRequest({ start: TEN + 30 * 60_000 }))
    expect(tooSoon).toMatchObject({ ok: false, reason: 'slot_taken' })
  })

  it('frees a booking whose Outlook event was deleted by hand, then books', async () => {
    // A stale row: no longer on Outlook, so the free check passes
    store.rows.push({
      id: 'old',
      lead_id: 'lead-y',
      meeting_date: new Date(TEN).toISOString(),
      ends_at: new Date(TEN + 30 * 60_000).toISOString(),
      blocked_until: new Date(TEN + 45 * 60_000).toISOString(),
      title: 'Old',
      attendee_name: 'Old',
      attendee_role: null,
      host_id: 'a',
      source: 'setter',
      booked_by: null,
      notes: null,
      status: 'booked',
      outlook_event_id: 'gone',
    })
    calendar.deadEvents.add('gone')
    // The free check counts the CRM's row, so pretend the picker saw it free
    const bookedCalls = store.bookedCalls.bind(store)
    store.bookedCalls = async () => []
    const result = await bookMeeting(deps, teamRequest())
    store.bookedCalls = bookedCalls
    expect(result.ok).toBe(true)
    expect(store.rows.find((r) => r.id === 'old')!.status).toBe('cancelled')
  })
})

describe('bookMeeting: what happens around the booking', () => {
  it('deletes the meeting again when Outlook refuses the event', async () => {
    calendar.failCreate = true
    const result = await bookMeeting(deps, teamRequest())
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(store.rows).toHaveLength(0)
  })

  it('passes "not allowed" through when the user cannot change the lead', async () => {
    store.forcedInsertCodes = ['denied']
    expect(await bookMeeting(deps, teamRequest())).toMatchObject({ ok: false, reason: 'not_allowed' })
  })

  it('puts the visitor on the invite and keeps team notes off it', async () => {
    await bookMeeting(deps, teamRequest({ notes: 'Budget is tight', inviteMessage: null }))
    expect(calendar.events[0]!.attendee).toEqual({ name: 'Pat Client', email: 'pat@example.test' })
    expect(calendar.events[0]!.body).not.toContain('Budget')
    expect(calendar.events[0]!.transactionId).toBe(store.rows[0]!.id)
    expect(store.activities).toEqual([{ leadId: 'lead-x', title: 'Call booked with Host a' }])
  })

  it('refuses an unknown or inactive host', async () => {
    expect(await bookMeeting(deps, teamRequest({ host: 'nobody' }))).toMatchObject({ ok: false, reason: 'not_bookable' })
  })
})

describe('bookMeeting: website round robin', () => {
  it('gives the call to the free host with the fewest recent website calls', async () => {
    store.load = new Map([
      ['a', { count: 3, last: NOW }],
      ['b', { count: 1, last: NOW }],
    ])
    const result = await bookMeeting(deps, websiteRequest())
    expect(result).toMatchObject({ ok: true, hostId: 'b' })
    expect(store.assigned.get('lead-1')).toBe('b')
  })

  it('moves to the next free host when the first one was just taken', async () => {
    store.forcedInsertCodes = ['overlap']
    const result = await bookMeeting(deps, websiteRequest())
    expect(result).toMatchObject({ ok: true, hostId: 'b' })
  })

  it('books two visitors at the same time with two hosts, then refuses a third', async () => {
    const one = await bookMeeting(deps, websiteRequest('one@example.test'))
    const two = await bookMeeting(deps, websiteRequest('two@example.test'))
    const three = await bookMeeting(deps, websiteRequest('three@example.test'))
    expect([one.ok && one.hostId, two.ok && two.hostId].sort()).toEqual(['a', 'b'])
    expect(three).toMatchObject({ ok: false, reason: 'slot_taken' })
  })

  it('only uses hosts who take website calls', async () => {
    store.hostList = [host('a', { takesWebsiteCalls: false }), host('b')]
    store.load = new Map([['b', { count: 9, last: NOW }]])
    expect(await bookMeeting(deps, websiteRequest())).toMatchObject({ ok: true, hostId: 'b' })
  })

  it('applies the website notice period', async () => {
    // 10:00 Monday is exactly 72 hours away; with 73 hours' notice it's too soon
    store.settingsValue = { ...store.settingsValue, minNoticeHours: 73 }
    expect(await bookMeeting(deps, websiteRequest())).toMatchObject({ ok: false, reason: 'slot_taken' })
    // The team isn't held to it
    expect((await bookMeeting(deps, teamRequest())).ok).toBe(true)
  })

  it('refuses when website booking is off', async () => {
    store.settingsValue = { ...store.settingsValue, websiteEnabled: false }
    expect(await bookMeeting(deps, websiteRequest())).toMatchObject({ ok: false, reason: 'not_bookable' })
  })

  it('records no lead when nobody is free', async () => {
    calendar.busyTimes.set('a', [{ start: TEN, end: TEN + 30 * 60_000 }])
    calendar.busyTimes.set('b', [{ start: TEN, end: TEN + 30 * 60_000 }])
    await bookMeeting(deps, websiteRequest())
    expect(store.leads.size).toBe(0)
  })
})

describe('listSlots', () => {
  it('lists who is free at each time, without one broken calendar hiding the rest', async () => {
    calendar.busy = async (hostId: string) => {
      if (hostId === 'a') throw new CalendarError('needs reconnect', true)
      return []
    }
    const { slots } = await listSlots(deps, { audience: 'team', from: TEN, to: TEN })
    expect(slots.get(TEN)).toEqual(['b'])
  })

  it('reads Outlook once a minute at most for the pickers', async () => {
    await listSlots(deps, { audience: 'team', from: TEN, to: TEN })
    await listSlots(deps, { audience: 'team', from: TEN, to: TEN })
    expect(calendar.busyCalls).toBe(2) // one per host, then cached
  })

  it('shows the website nothing when it is off', async () => {
    store.settingsValue = { ...store.settingsValue, websiteEnabled: false }
    const { slots } = await listSlots(deps, { audience: 'website', from: TEN, to: TEN })
    expect(slots.size).toBe(0)
  })
})

describe('cancelMeeting', () => {
  it('cancels the Outlook event and frees the time', async () => {
    const booked = await bookMeeting(deps, teamRequest())
    expect(booked.ok).toBe(true)
    const id = booked.ok ? booked.meetingId : ''
    expect(await cancelMeeting(deps, id, 'Sam')).toEqual({ ok: true })
    expect(calendar.cancelled).toEqual(['evt-1'])
    expect((await bookMeeting(deps, teamRequest())).ok).toBe(true)
  })

  it('keeps the booking when Outlook cannot cancel it', async () => {
    const booked = await bookMeeting(deps, teamRequest())
    const id = booked.ok ? booked.meetingId : ''
    calendar.cancelEvent = async () => {
      throw new CalendarError('Graph is down')
    }
    expect(await cancelMeeting(deps, id, 'Sam')).toMatchObject({ ok: false })
    expect(store.rows[0]!.status).toBe('booked')
  })
})
