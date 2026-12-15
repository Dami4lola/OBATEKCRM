import { timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { requireTeamMember } from '@/lib/api/guards'
import {
  CALENDAR_OAUTH_COOKIE,
  calendarDomain,
  exchangeCalendarCode,
  forgetCalendarAccess,
  saveMyCalendar,
  signedInAddress,
} from '@/lib/booking/calendar'

function sameString(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

// Microsoft redirects here after sign-in. Only fixed error codes go back
// to the page, never Microsoft's text.
export async function GET(request: NextRequest) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  const finish = (query: string) => {
    const response = NextResponse.redirect(new URL(`/settings?${query}`, appUrl))
    response.cookies.set(CALENDAR_OAUTH_COOKIE, '', { path: '/api/calendar', maxAge: 0 })
    return response
  }

  const params = request.nextUrl.searchParams
  if (params.get('error')) return finish('calendar_error=denied')

  const [expectedState, verifier] = (request.cookies.get(CALENDAR_OAUTH_COOKIE)?.value ?? '').split('.')
  const state = params.get('state') ?? ''
  const code = params.get('code') ?? ''
  if (!expectedState || !verifier || !code || !sameString(state, expectedState)) {
    return finish('calendar_error=state')
  }

  const guard = await requireTeamMember()
  if (!guard.ok) return finish('calendar_error=access')

  try {
    const tokens = await exchangeCalendarCode(code, verifier)
    const address = await signedInAddress(tokens.accessToken)
    // Client calls go on the business domain, never the outreach one
    if (!address.endsWith(`@${calendarDomain()}`)) return finish('calendar_error=domain')

    await saveMyCalendar(guard.supabase, address, tokens.refreshToken)
    forgetCalendarAccess(guard.user.id)
    return finish('calendar=connected')
  } catch (error) {
    console.error('Calendar callback error:', error instanceof Error ? error.message : error)
    return finish('calendar_error=failed')
  }
}
