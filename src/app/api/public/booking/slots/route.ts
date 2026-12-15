import { NextRequest, NextResponse } from 'next/server'
import { hasValidBookingProxySecret } from '@/lib/api/guards'
import { listSlots } from '@/lib/booking/book'
import { rangeFrom } from '@/lib/booking/requests'
import { bookingDeps } from '@/lib/booking/server'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// Free times for the website's booking modal, reached only through the
// site's Caddy proxy (/api/booking/slots). No host names or ids go out.
export async function GET(request: NextRequest) {
  if (!hasValidBookingProxySecret(request)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  try {
    const deps = bookingDeps()
    const { from, to } = rangeFrom(request.nextUrl.searchParams, deps.now())
    const settings = await deps.store.settings()
    if (!settings.websiteEnabled) {
      return NextResponse.json({ enabled: false, slotMinutes: settings.slotMinutes, slots: [] }, { headers: NO_STORE })
    }
    const { slots, slotMinutes } = await listSlots(deps, { audience: 'website', from, to })
    return NextResponse.json(
      { enabled: true, slotMinutes, slots: [...slots.keys()].map((t) => new Date(t).toISOString()) },
      { headers: NO_STORE }
    )
  } catch (error) {
    console.error('Public booking slots:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Booking is unavailable' }, { status: 503, headers: NO_STORE })
  }
}
