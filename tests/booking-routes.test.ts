import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The public booking routes the website's Caddy proxy calls. The booking
// logic is mocked here; tests/booking-book.test.ts covers it.

vi.mock('server-only', () => ({}))

const bookMeeting = vi.fn()
const upcomingWebsiteCall = vi.fn()
vi.mock('@/lib/booking/server', () => ({
  bookingDeps: () => ({ store: { upcomingWebsiteCall, settings: async () => ({ websiteEnabled: true, slotMinutes: 30 }) }, now: () => Date.now() }),
}))
vi.mock('@/lib/booking/book', async (original) => ({
  ...(await original<typeof import('@/lib/booking/book')>()),
  bookMeeting: (...args: unknown[]) => bookMeeting(...args),
}))

const SECRET = 'x'.repeat(40)
const START = '2030-01-07T15:00:00.000Z'

function post(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://crm.test/api/public/booking', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'x-booking-secret': SECRET, 'x-booking-client-ip': '203.0.113.5', ...headers },
  })
}

const valid = {
  start: START,
  name: 'Pat Visitor',
  email: 'pat@example.test',
  company: 'Pat Co',
  message: 'We want to automate intake.',
}

async function route() {
  vi.resetModules()
  return import('@/app/api/public/booking/route')
}

beforeEach(() => {
  process.env.BOOKING_PROXY_SECRET = SECRET
  bookMeeting.mockReset()
  upcomingWebsiteCall.mockReset().mockResolvedValue(null)
  bookMeeting.mockResolvedValue({ ok: true, start: Date.parse(START), end: Date.parse(START) + 1_800_000 })
})

describe('POST /api/public/booking', () => {
  it('answers 404 without the proxy secret, or with a wrong one', async () => {
    const { POST } = await route()
    expect((await POST(post(valid, { 'x-booking-secret': '' }))).status).toBe(404)
    expect((await POST(post(valid, { 'x-booking-secret': 'y'.repeat(40) }))).status).toBe(404)
    expect(bookMeeting).not.toHaveBeenCalled()
  })

  it('answers 404 when the secret is not configured, or too short', async () => {
    const { POST } = await route()
    process.env.BOOKING_PROXY_SECRET = ''
    expect((await POST(post(valid, { 'x-booking-secret': '' }))).status).toBe(404)
    process.env.BOOKING_PROXY_SECRET = 'short'
    expect((await POST(post(valid, { 'x-booking-secret': 'short' }))).status).toBe(404)
  })

  it('books a valid request through the round robin', async () => {
    const { POST } = await route()
    const response = await POST(post(valid))
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(bookMeeting.mock.calls[0]![1]).toMatchObject({
      host: 'auto',
      source: 'website',
      start: Date.parse(START),
      attendee: { name: 'Pat Visitor', email: 'pat@example.test' },
      websiteLead: { company: 'Pat Co', message: 'We want to automate intake.' },
    })
  })

  it('pretends to succeed for the honeypot and books nothing', async () => {
    const { POST } = await route()
    expect((await POST(post({ ...valid, botcheck: true }))).status).toBe(201)
    expect(bookMeeting).not.toHaveBeenCalled()
  })

  it('refuses bad input with 422, bad JSON with 400 and a big body with 413', async () => {
    const { POST } = await route()
    expect((await POST(post({ ...valid, email: 'nope' }))).status).toBe(422)
    expect((await POST(post({ ...valid, start: 'tomorrow' }))).status).toBe(422)
    expect((await POST(post({ ...valid, message: 'short' }))).status).toBe(422)
    expect((await POST(post('{not json'))).status).toBe(400)
    expect((await POST(post({ ...valid, message: 'x'.repeat(11_000) }))).status).toBe(413)
  })

  it('limits each visitor to 5 tries in 10 minutes, counting visitors apart', async () => {
    const { POST } = await route()
    for (let i = 0; i < 5; i++) expect((await POST(post(valid))).status).toBe(201)
    expect((await POST(post(valid))).status).toBe(429)
    expect((await POST(post(valid, { 'x-booking-client-ip': '198.51.100.7' }))).status).toBe(201)
  })

  it('says when the time was just taken', async () => {
    bookMeeting.mockResolvedValue({ ok: false, reason: 'slot_taken', message: 'Taken' })
    const { POST } = await route()
    const response = await POST(post(valid))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'slot_taken' })
  })

  it('refuses a second upcoming call for the same email', async () => {
    upcomingWebsiteCall.mockResolvedValue(Date.parse(START))
    const { POST } = await route()
    const response = await POST(post(valid))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'already_booked', start: START })
    expect(bookMeeting).not.toHaveBeenCalled()
  })

  it('answers 503 when booking is off or a calendar is down, so the site falls back', async () => {
    bookMeeting.mockResolvedValue({ ok: false, reason: 'unavailable', message: 'Graph is down' })
    const { POST } = await route()
    expect((await POST(post(valid))).status).toBe(503)
    bookMeeting.mockRejectedValue(new Error('db down'))
    expect((await POST(post(valid))).status).toBe(503)
  })
})

describe('GET /api/public/booking/slots', () => {
  it('answers 404 without the proxy secret', async () => {
    vi.resetModules()
    const { GET } = await import('@/app/api/public/booking/slots/route')
    const response = await GET(new NextRequest('http://crm.test/api/public/booking/slots'))
    expect(response.status).toBe(404)
  })
})
