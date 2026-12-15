import { NextRequest, NextResponse } from 'next/server'
import { hasValidBookingProxySecret } from '@/lib/api/guards'
import { bookMeeting } from '@/lib/booking/book'
import { createRateLimiter, isBot, publicBookingSchema } from '@/lib/booking/requests'
import { bookingDeps } from '@/lib/booking/server'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }
const MAX_BODY = 10_000
// 5 tries per 10 minutes per visitor
const allow = createRateLimiter(5, 10 * 60_000)

function reply(body: object, status: number) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

// A visitor books a call from the website's modal, through the site's
// Caddy proxy (/api/booking). It goes to whichever host taking website
// calls is free, fewest website calls first, and lands in the CRM as a
// "Website inquiry" lead with a meeting (026, 027).
export async function POST(request: NextRequest) {
  if (!hasValidBookingProxySecret(request)) return reply({ error: 'Not found' }, 404)

  const raw = await request.text()
  if (raw.length > MAX_BODY) return reply({ error: 'Too large' }, 413)

  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return reply({ error: 'Invalid JSON' }, 400)
  }
  const parsed = publicBookingSchema.safeParse(json)
  if (!parsed.success) {
    return reply({ error: 'Check the form', fields: parsed.error.issues.map((i) => i.path.join('.')) }, 422)
  }
  const body = parsed.data

  // A bot ticked the hidden box: look successful, do nothing
  if (isBot(body.botcheck)) {
    return reply({ start: new Date(body.start).toISOString(), end: new Date(body.start + 30 * 60_000).toISOString() }, 201)
  }

  const ip = request.headers.get('x-booking-client-ip')?.trim() || 'unknown'
  if (!allow(ip)) return reply({ error: 'Too many tries. Wait a few minutes.', code: 'rate_limited' }, 429)

  try {
    const deps = bookingDeps()
    const existing = await deps.store.upcomingWebsiteCall(body.email, deps.now())
    if (existing) {
      return reply(
        { error: 'You already have a call booked', code: 'already_booked', start: new Date(existing).toISOString() },
        409
      )
    }

    const result = await bookMeeting(deps, {
      host: 'auto',
      start: body.start,
      source: 'website',
      bookedBy: null,
      attendee: { name: body.name, email: body.email },
      title: `OBATEK diagnostic call: ${body.company}`,
      websiteLead: {
        name: body.name,
        email: body.email,
        company: body.company,
        phone: body.phone || null,
        website: null,
        message: body.message,
        page: body.page || null,
      },
      inviteMessage: body.message,
    })

    if (result.ok) {
      return reply({ start: new Date(result.start).toISOString(), end: new Date(result.end).toISOString() }, 201)
    }
    if (result.reason === 'slot_taken') return reply({ error: result.message, code: 'slot_taken' }, 409)
    // Off, nobody free to take calls, or a calendar down: the site falls back to its request form
    console.error('Public booking refused:', result.reason, result.message)
    return reply({ error: 'Booking is unavailable', code: result.reason }, 503)
  } catch (error) {
    console.error('Public booking:', error instanceof Error ? error.message : error)
    return reply({ error: 'Booking is unavailable' }, 503)
  }
}
