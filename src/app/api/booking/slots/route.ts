import { NextRequest, NextResponse } from 'next/server'
import { requireTeamMember } from '@/lib/api/guards'
import { listSlots } from '@/lib/booking/book'
import { rangeFrom } from '@/lib/booking/requests'
import { bookingDeps } from '@/lib/booking/server'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Free times for the team's booking screen: one host (?host=<id>) or
// everyone who takes calls (?host=auto), with who is free at each time
export async function GET(request: NextRequest) {
  const guard = await requireTeamMember()
  if (!guard.ok) return guard.response

  const host = request.nextUrl.searchParams.get('host') ?? 'auto'
  if (host !== 'auto' && !UUID.test(host)) {
    return NextResponse.json({ error: 'Unknown host' }, { status: 400 })
  }
  try {
    const deps = bookingDeps()
    const { from, to } = rangeFrom(request.nextUrl.searchParams, deps.now())
    const { slots, slotMinutes } = await listSlots(deps, {
      audience: 'team',
      hostIds: host === 'auto' ? undefined : [host],
      from,
      to,
    })
    return NextResponse.json({
      slotMinutes,
      slots: [...slots.entries()].map(([start, hostIds]) => ({ start: new Date(start).toISOString(), hostIds })),
    })
  } catch (error) {
    console.error('Booking slots:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not read the calendars' }, { status: 503 })
  }
}
