import { createHmac } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { bookMeeting, cancelMeeting, clearBusyCache, listSlots, type BookingDeps, type BookRequest } from '@/lib/booking/book'
import type { CalendarApi } from '@/lib/booking/types'

// The real booking store against a real Postgres through PostgREST (what
// Supabase runs), with Outlook faked. Skipped unless BOOKING_IT_REST is
// set. To run it locally:
//   docker run -d --name booking-pg -e POSTGRES_PASSWORD=pg -p 55432:5432 postgres:15
//   load Supabase stand-ins (auth.uid(), auth.role(), roles anon, authenticated,
//   service_role, authenticator), supabase-setup.sql, every migration, then
//   supabase/tests/booking_integration_seed.sql
//   docker run -d --name booking-rest --network <with booking-pg> -p 53000:3000 \
//     -e PGRST_DB_URI=postgres://authenticator:pg@booking-pg:5432/postgres \
//     -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET=$SECRET postgrest/postgrest
//   BOOKING_IT_REST=http://localhost:53000 BOOKING_IT_JWT_SECRET=$SECRET npx vitest run tests/booking-store.integration.test.ts

vi.mock('server-only', () => ({}))

const REST = process.env.BOOKING_IT_REST
const SECRET = process.env.BOOKING_IT_JWT_SECRET ?? ''

const HOST1 = '00000000-0000-4000-a000-0000000011a1'
const HOST2 = '00000000-0000-4000-a000-0000000011a2'
const SETTER = '00000000-0000-4000-a000-0000000011a3'
const LEAD1 = '00000000-0000-4000-a000-0000000011b1' // the setter's
const LEAD2 = '00000000-0000-4000-a000-0000000011b2' // someone else's

// Monday Jan 7 2030 in Ottawa (EST, UTC-5)
const at = (localTime: string) => Date.parse(`2030-01-07T${localTime}:00-05:00`)
const NOW = Date.parse('2030-01-01T12:00:00Z')

function jwt(claims: object): string {
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}`
  return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`
}

const fakeCalendar = (): CalendarApi & { created: number } => {
  let created = 0
  return {
    get created() {
      return created
    },
    busy: async () => [],
    createEvent: async () => ({ id: `evt-${++created}-${Math.random()}`, joinUrl: 'https://teams.example/x' }),
    cancelEvent: async () => {},
    eventIsLive: async () => true,
  }
}

describe.skipIf(!REST)('booking store against Postgres', () => {
  // supabase-js calls <url>/rest/v1/...; PostgREST serves at its root
  let proxy: http.Server
  let url = ''
  let admin: SupabaseClient<Database>
  let setter: SupabaseClient<Database>
  let supabaseBookingStore: typeof import('@/lib/booking/store').supabaseBookingStore

  beforeAll(async () => {
    proxy = http.createServer((req, res) => {
      const target = new URL(REST!)
      const upstream = http.request(
        { host: target.hostname, port: target.port, path: req.url!.replace(/^\/rest\/v1/, ''), method: req.method, headers: { ...req.headers, host: target.host } },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers)
          up.pipe(res)
        }
      )
      req.pipe(upstream)
    })
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const options = { auth: { persistSession: false, autoRefreshToken: false } }
    admin = createClient<Database>(url, jwt({ role: 'service_role' }), options)
    setter = createClient<Database>(url, jwt({ role: 'authenticated', sub: SETTER }), options)
    ;({ supabaseBookingStore } = await import('@/lib/booking/store'))
    clearBusyCache()
  })

  afterAll(() => proxy?.close())

  const deps = (user?: SupabaseClient<Database>): BookingDeps => ({
    store: supabaseBookingStore(admin, user),
    calendar: fakeCalendar(),
    now: () => NOW,
  })

  const website = (email: string, start = at('10:00')): BookRequest => ({
    host: 'auto',
    start,
    source: 'website',
    bookedBy: null,
    attendee: { name: 'IT Visitor', email },
    title: 'OBATEK diagnostic call: IT Co',
    websiteLead: { name: 'IT Visitor', email, company: 'IT Co', phone: null, website: null, message: 'Hello from a test', page: '/' },
    inviteMessage: 'Hello from a test',
  })

  const team = (start: number, extra: Partial<BookRequest> = {}): BookRequest => ({
    host: HOST1,
    start,
    source: 'setter',
    bookedBy: SETTER,
    bookedByName: 'Sam Setter',
    attendee: { name: 'IT Lead One', email: 'it-lead1@example.test', role: 'decision_maker' },
    title: 'IT call',
    leadId: LEAD1,
    ...extra,
  })

  it('lists both hosts as free on Monday morning', async () => {
    const { slots } = await listSlots(deps(), { audience: 'website', from: at('09:00'), to: at('12:00') })
    expect(slots.get(at('10:00'))?.sort()).toEqual([HOST1, HOST2])
  })

  it('books website visitors round robin into Website inquiry, then refuses a third', async () => {
    const one = await bookMeeting(deps(), website('it-one@example.test'))
    const two = await bookMeeting(deps(), website('it-two@example.test'))
    const three = await bookMeeting(deps(), website('it-three@example.test'))
    expect(one.ok && two.ok).toBe(true)
    expect([one.ok && one.hostId, two.ok && two.hostId].sort()).toEqual([HOST1, HOST2])
    expect(three).toMatchObject({ ok: false, reason: 'slot_taken' })

    const { data: lead } = await admin
      .from('leads')
      .select('id, lead_source, assigned_to, stages(name)')
      .eq('email', 'it-one@example.test')
      .single()
    expect(lead).toMatchObject({ lead_source: 'website', stages: { name: 'Website inquiry' } })
    expect(lead!.assigned_to).toBe(one.ok ? one.hostId : null)

    const store = supabaseBookingStore(admin)
    expect(await store.upcomingWebsiteCall('IT-One@example.test', NOW)).toBe(at('10:00'))
    expect(await store.upcomingWebsiteCall('it-nobody@example.test', NOW)).toBeNull()
  })

  it('books for a setter under their own lead permissions', async () => {
    const result = await bookMeeting(deps(setter), team(at('11:00')))
    expect(result).toMatchObject({ ok: true, hostId: HOST1 })
    const { data } = await admin.from('meetings').select('booked_by, source, outlook_event_id').eq('id', result.ok ? result.meetingId : '').single()
    expect(data).toMatchObject({ booked_by: SETTER, source: 'setter' })
    expect(data!.outlook_event_id).toBeTruthy()
  })

  it("refuses a setter booking for someone else's lead", async () => {
    const result = await bookMeeting(deps(setter), team(at('14:00'), { leadId: LEAD2 }))
    expect(result).toMatchObject({ ok: false, reason: 'not_allowed' })
  })

  it('lets exactly one of three simultaneous setter bookings win', async () => {
    const results = await Promise.all([
      bookMeeting(deps(setter), team(at('13:00'))),
      bookMeeting(deps(setter), team(at('13:00'))),
      bookMeeting(deps(setter), team(at('13:00'))),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === 'slot_taken')).toBe(true)
    const { count } = await admin
      .from('meetings')
      .select('id', { count: 'exact', head: true })
      .eq('host_id', HOST1)
      .eq('status', 'booked')
      .eq('meeting_date', new Date(at('13:00')).toISOString())
    expect(count).toBe(1)
  })

  it('stops a setter moving a booked call outside the booking screen', async () => {
    const { data: call } = await admin.from('meetings').select('id').eq('host_id', HOST1).eq('source', 'setter').limit(1).single()
    const { error } = await setter.from('meetings').update({ meeting_date: new Date(at('16:00')).toISOString() }).eq('id', call!.id)
    expect(error?.code).toBe('42501')
    const { error: notesError } = await setter.from('meetings').update({ notes: 'Went well' }).eq('id', call!.id)
    expect(notesError).toBeNull()
  })

  it('frees the time when a call is cancelled', async () => {
    const booked = await bookMeeting(deps(setter), team(at('15:00')))
    expect(booked.ok).toBe(true)
    expect(await bookMeeting(deps(setter), team(at('15:00')))).toMatchObject({ ok: false, reason: 'slot_taken' })
    expect(await cancelMeeting(deps(), booked.ok ? booked.meetingId : '', 'Sam')).toEqual({ ok: true })
    expect((await bookMeeting(deps(setter), team(at('15:00')))).ok).toBe(true)
  })
})
