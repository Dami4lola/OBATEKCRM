import { NextResponse } from 'next/server'
import { requireTeamMember } from '@/lib/api/guards'
import { CALENDAR_OAUTH_COOKIE, newCalendarAuthRequest } from '@/lib/booking/calendar'
import { CalendarError } from '@/lib/booking/types'

function settingsUrl(appUrl: string, error: string) {
  return new URL(`/settings?calendar_error=${error}`, appUrl)
}

// Starts the Microsoft sign-in for the signed-in person's own calendar
export async function GET() {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  const guard = await requireTeamMember()
  if (!guard.ok) return NextResponse.redirect(settingsUrl(appUrl, 'access'))

  try {
    const auth = newCalendarAuthRequest()
    const response = NextResponse.redirect(auth.url)
    response.cookies.set(CALENDAR_OAUTH_COOKIE, `${auth.state}.${auth.verifier}`, {
      httpOnly: true,
      sameSite: 'lax',
      secure: appUrl.startsWith('https://'),
      path: '/api/calendar',
      maxAge: 600,
    })
    return response
  } catch (error) {
    if (error instanceof CalendarError) return NextResponse.redirect(settingsUrl(appUrl, 'config'))
    console.error('Calendar connect error:', error)
    return NextResponse.redirect(settingsUrl(appUrl, 'failed'))
  }
}
