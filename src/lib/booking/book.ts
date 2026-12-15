import { computeSlots, type HostAvailability, type Interval, type SlotRules } from './slots'
import { CalendarError, type CalendarApi } from './types'

// Booking a call (027_booking.sql, OUTREACH_PLAN.md "Booking calls").
// One path for the team's booking screen and the website:
//   1. read the host's calendar fresh and check the time is still free
//   2. insert the meeting: the database refuses an overlap for that host
//      (meetings_no_overlap), so two people booking at once can't both win
//   3. only then put it on the host's Outlook calendar; if that fails the
//      meeting row is deleted again
// No double bookings rests on step 2, not on the checks before it.

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
// The team books from 15 minutes ahead; the website uses min_notice_hours
export const TEAM_NOTICE_MINUTES = 15

export interface BookingSettings {
  websiteEnabled: boolean
  slotMinutes: number
  minNoticeHours: number
  maxDaysAhead: number
}

export interface HostRecord extends HostAvailability {
  name: string
  takesWebsiteCalls: boolean
}

export interface BookedCall {
  hostId: string
  start: number
  blockedUntil: number
}

export interface NewMeetingRow {
  lead_id: string
  meeting_date: string
  ends_at: string
  blocked_until: string
  title: string
  attendee_name: string
  attendee_role: 'employee' | 'decision_maker' | null
  host_id: string
  source: 'setter' | 'website'
  booked_by: string | null
  notes: string | null
}

export type InsertResult =
  | { ok: true; id: string }
  // overlap: the database refused it (23P01). deadlock: two bookings for
  // the same time collided mid-insert (40P01); Postgres cancels one.
  | { ok: false; code: 'overlap' | 'deadlock' | 'denied' }

export interface WebsiteLead {
  name: string
  email: string
  company: string | null
  phone: string | null
  website: string | null
  message: string | null
  page: string | null
}

// Everything booking reads or writes. supabaseBookingStore() is the real one.
export interface BookingStore {
  settings(): Promise<BookingSettings>
  // Hosts who are active, on the team and have a working calendar login
  hosts(ids?: string[]): Promise<HostRecord[]>
  bookedCalls(hostIds: string[], from: number, to: number): Promise<BookedCall[]>
  // Booked calls per host made since a time (only website ones, or all),
  // for the round robin
  callLoad(hostIds: string[], since: number, onlyWebsite: boolean): Promise<Map<string, { count: number; last: number }>>
  recordWebsiteLead(lead: WebsiteLead): Promise<string>
  assignLeadIfUnowned(leadId: string, hostId: string): Promise<void>
  // As the signed-in user for team bookings (their lead permissions apply),
  // as the server for website bookings
  insertMeeting(row: NewMeetingRow): Promise<InsertResult>
  conflictingCalls(hostId: string, start: number, blockedUntil: number): Promise<{ id: string; outlookEventId: string | null }[]>
  markCancelled(meetingId: string): Promise<void>
  deleteMeeting(meetingId: string): Promise<void>
  saveEvent(meetingId: string, eventId: string, joinUrl: string | null): Promise<void>
  addActivity(leadId: string, title: string, description: string): Promise<void>
  meeting(meetingId: string): Promise<{
    id: string
    leadId: string
    hostId: string | null
    status: 'booked' | 'cancelled'
    start: number
    outlookEventId: string | null
  } | null>
  upcomingWebsiteCall(email: string, now: number): Promise<number | null>
}

export interface BookingDeps {
  store: BookingStore
  calendar: CalendarApi
  now: () => number
}

// ---------- free times ----------

// Busy times per host, kept briefly for the slot pickers. Booking itself
// always reads fresh.
const busyCache = new Map<string, { at: number; from: number; to: number; busy: Interval[] }>()
const CACHE_MS = 60_000

export function clearBusyCache(): void {
  busyCache.clear()
}

async function busyFor(
  deps: BookingDeps,
  host: HostRecord,
  from: number,
  to: number,
  booked: BookedCall[],
  cached: boolean
): Promise<Interval[]> {
  let outlook: Interval[] | undefined
  const hit = busyCache.get(host.userId)
  if (cached && hit && deps.now() - hit.at < CACHE_MS && hit.from <= from && hit.to >= to) {
    outlook = hit.busy
  } else {
    outlook = await deps.calendar.busy(host.userId, from, to)
    busyCache.set(host.userId, { at: deps.now(), from, to, busy: outlook })
  }
  // The CRM's own bookings count too, even before Outlook shows them
  const crm = booked
    .filter((b) => b.hostId === host.userId)
    .map((b) => ({ start: b.start, end: b.blockedUntil - host.bufferMinutes * MINUTE }))
  return [...outlook, ...crm]
}

function rulesFor(settings: BookingSettings, audience: 'team' | 'website'): SlotRules {
  return {
    slotMinutes: settings.slotMinutes,
    minNoticeMinutes: audience === 'website' ? settings.minNoticeHours * 60 : TEAM_NOTICE_MINUTES,
    maxDaysAhead: settings.maxDaysAhead,
  }
}

// Free slot starts, and which hosts are free at each
export async function listSlots(
  deps: BookingDeps,
  options: { hostIds?: string[]; audience: 'team' | 'website'; from: number; to: number }
): Promise<{ slots: Map<number, string[]>; slotMinutes: number }> {
  const settings = await deps.store.settings()
  const slots = new Map<number, string[]>()
  if (options.audience === 'website' && !settings.websiteEnabled) return { slots, slotMinutes: settings.slotMinutes }

  let hosts = await deps.store.hosts(options.hostIds)
  if (options.audience === 'website') hosts = hosts.filter((h) => h.takesWebsiteCalls)
  if (hosts.length === 0) return { slots, slotMinutes: settings.slotMinutes }

  const now = deps.now()
  const from = Math.max(options.from, now)
  const to = Math.min(options.to, now + settings.maxDaysAhead * DAY)
  if (to < from) return { slots, slotMinutes: settings.slotMinutes }

  // A day either side: the cap counts whole days, buffers reach across
  const booked = await deps.store.bookedCalls(hosts.map((h) => h.userId), from - DAY, to + DAY)
  const rules = rulesFor(settings, options.audience)

  await Promise.all(
    hosts.map(async (host) => {
      let busy: Interval[]
      try {
        busy = await busyFor(deps, host, from - DAY, to + DAY, booked, true)
      } catch (error) {
        // One host's broken login mustn't hide everyone else's times
        console.error(`Booking: no calendar for host ${host.userId}:`, error instanceof Error ? error.message : error)
        return
      }
      const starts = computeSlots({
        host,
        rules,
        busy,
        booked: booked.filter((b) => b.hostId === host.userId).map((b) => b.start),
        now,
        from,
        to,
      })
      for (const start of starts) slots.set(start, [...(slots.get(start) ?? []), host.userId])
    })
  )
  return { slots: new Map([...slots.entries()].sort(([a], [b]) => a - b)), slotMinutes: settings.slotMinutes }
}

// ---------- booking ----------

export interface BookRequest {
  // A host's id, or 'auto': whoever is free and has had the fewest calls
  // lately (website: hosts taking website calls, counting website calls)
  host: string
  start: number
  source: 'setter' | 'website'
  bookedBy: string | null
  bookedByName?: string
  attendee: { name: string; email: string; role?: 'employee' | 'decision_maker' | null }
  title: string
  // Team bookings: the lead the call is about
  leadId?: string
  // Website bookings: becomes or matches a lead
  websiteLead?: WebsiteLead
  // Kept in the CRM only, never put on the invite
  notes?: string | null
  // On the invite
  inviteMessage?: string | null
}

export type BookResult =
  | { ok: true; meetingId: string; hostId: string; hostName: string; start: number; end: number; joinUrl: string | null }
  | { ok: false; reason: 'slot_taken' | 'not_bookable' | 'not_allowed' | 'unavailable'; message: string }

const TAKEN: BookResult = { ok: false, reason: 'slot_taken', message: 'That time was just taken. Pick another.' }

function formatWhen(ms: number, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(ms)
}

function inviteBody(request: BookRequest): string {
  const lines = []
  if (request.inviteMessage) lines.push(`What you'd like to discuss:\n${request.inviteMessage}`, '')
  lines.push('The Teams link is in this invitation.', 'To change the time, reply to this email.', '', 'OBATEK · https://www.obatek.net')
  return lines.join('\n')
}

async function hostsInOrder(deps: BookingDeps, request: BookRequest): Promise<HostRecord[]> {
  if (request.host !== 'auto') return deps.store.hosts([request.host])
  const website = request.source === 'website'
  let hosts = await deps.store.hosts()
  if (website) hosts = hosts.filter((h) => h.takesWebsiteCalls)
  const load = await deps.store.callLoad(
    hosts.map((h) => h.userId),
    deps.now() - 30 * DAY,
    website
  )
  return hosts.sort((a, b) => {
    const la = load.get(a.userId) ?? { count: 0, last: 0 }
    const lb = load.get(b.userId) ?? { count: 0, last: 0 }
    return la.count - lb.count || la.last - lb.last || a.userId.localeCompare(b.userId)
  })
}

// Frees a booking whose Outlook event was deleted or cancelled by hand,
// so the time it holds can be booked again. Returns whether any was freed.
async function freeStaleCalls(deps: BookingDeps, hostId: string, start: number, blockedUntil: number): Promise<boolean> {
  let freed = false
  for (const call of await deps.store.conflictingCalls(hostId, start, blockedUntil)) {
    if (!call.outlookEventId) continue
    if (!(await deps.calendar.eventIsLive(hostId, call.outlookEventId))) {
      await deps.store.markCancelled(call.id)
      freed = true
    }
  }
  return freed
}

export async function bookMeeting(deps: BookingDeps, request: BookRequest): Promise<BookResult> {
  const settings = await deps.store.settings()
  if (request.source === 'website' && !settings.websiteEnabled) {
    return { ok: false, reason: 'not_bookable', message: 'Booking on the website is turned off' }
  }
  const slot = settings.slotMinutes * MINUTE
  const end = request.start + slot
  const rules = rulesFor(settings, request.source === 'website' ? 'website' : 'team')

  const candidates = await hostsInOrder(deps, request)
  if (candidates.length === 0) {
    return { ok: false, reason: 'not_bookable', message: 'Nobody can take calls at the moment' }
  }

  // 1. Who is still free at that time, read fresh
  const booked = await deps.store.bookedCalls(
    candidates.map((h) => h.userId),
    request.start - DAY,
    request.start + DAY
  )
  const free: HostRecord[] = []
  for (const host of candidates) {
    let busy: Interval[]
    try {
      busy = await busyFor(deps, host, request.start - DAY, request.start + DAY, booked, false)
    } catch (error) {
      if (request.host !== 'auto') {
        return { ok: false, reason: 'unavailable', message: error instanceof Error ? error.message : 'Calendar unavailable' }
      }
      continue
    }
    const open = computeSlots({
      host,
      rules,
      busy,
      booked: booked.filter((b) => b.hostId === host.userId).map((b) => b.start),
      now: deps.now(),
      from: request.start,
      to: request.start,
    })
    if (open.includes(request.start)) free.push(host)
  }
  if (free.length === 0) return TAKEN

  // The lead the call is about
  let leadId = request.leadId
  if (!leadId && request.websiteLead) leadId = await deps.store.recordWebsiteLead(request.websiteLead)
  if (!leadId) return { ok: false, reason: 'not_bookable', message: 'A booking needs a lead' }

  // 2. Claim the time: the database decides
  for (const host of free) {
    const blockedUntil = end + host.bufferMinutes * MINUTE
    const row: NewMeetingRow = {
      lead_id: leadId,
      meeting_date: new Date(request.start).toISOString(),
      ends_at: new Date(end).toISOString(),
      blocked_until: new Date(blockedUntil).toISOString(),
      title: request.title,
      attendee_name: request.attendee.name,
      attendee_role: request.attendee.role ?? null,
      host_id: host.userId,
      source: request.source,
      booked_by: request.bookedBy,
      notes: request.notes ?? null,
    }

    let inserted = await deps.store.insertMeeting(row)
    // A collision mid-insert: try once more, which now sees the winner
    if (!inserted.ok && inserted.code === 'deadlock') inserted = await deps.store.insertMeeting(row)
    if (!inserted.ok && inserted.code === 'overlap' && (await freeStaleCalls(deps, host.userId, request.start, blockedUntil))) {
      inserted = await deps.store.insertMeeting(row)
    }
    if (!inserted.ok) {
      if (inserted.code === 'denied') {
        return { ok: false, reason: 'not_allowed', message: "You can't book calls for this lead" }
      }
      continue
    }

    // 3. On the host's calendar, with the Teams link and the invitation
    let event: { id: string; joinUrl: string | null }
    try {
      event = await deps.calendar.createEvent(host.userId, {
        transactionId: inserted.id,
        subject: request.title,
        body: inviteBody(request),
        start: request.start,
        end,
        attendee: { name: request.attendee.name, email: request.attendee.email },
      })
    } catch (error) {
      await deps.store.deleteMeeting(inserted.id)
      const message = error instanceof CalendarError ? error.message : 'The calendar could not be reached'
      console.error('Booking: creating the event failed:', error instanceof Error ? error.message : error)
      return { ok: false, reason: 'unavailable', message }
    }
    await deps.store.saveEvent(inserted.id, event.id, event.joinUrl)
    busyCache.delete(host.userId)

    if (request.source === 'website') await deps.store.assignLeadIfUnowned(leadId, host.userId)
    await deps.store.addActivity(
      leadId,
      `Call booked with ${host.name}`,
      [
        formatWhen(request.start, host.timezone),
        request.source === 'website' ? 'Booked on the website' : `Booked by ${request.bookedByName ?? 'the team'}`,
      ].join('\n')
    )

    return {
      ok: true,
      meetingId: inserted.id,
      hostId: host.userId,
      hostName: host.name,
      start: request.start,
      end,
      joinUrl: event.joinUrl,
    }
  }
  return TAKEN
}

// ---------- cancelling ----------

export async function cancelMeeting(
  deps: BookingDeps,
  meetingId: string,
  cancelledByName: string
): Promise<{ ok: true } | { ok: false; message: string }> {
  const meeting = await deps.store.meeting(meetingId)
  if (!meeting) return { ok: false, message: 'No such meeting' }
  if (meeting.status === 'cancelled') return { ok: true }

  if (meeting.outlookEventId && meeting.hostId) {
    try {
      await deps.calendar.cancelEvent(
        meeting.hostId,
        meeting.outlookEventId,
        'This call has been cancelled. Reply to this email to find another time.'
      )
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The calendar could not be reached' }
    }
  }
  await deps.store.markCancelled(meeting.id)
  if (meeting.hostId) busyCache.delete(meeting.hostId)
  await deps.store.addActivity(meeting.leadId, 'Call cancelled', `Cancelled by ${cancelledByName}`)
  return { ok: true }
}
