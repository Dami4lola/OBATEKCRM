'use client'

import { useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { useRole } from '@/components/providers/role-provider'
import { MailboxCard } from '@/components/outreach/mailbox-card'
import { TeamCard } from '@/components/settings/team-card'
import { CalendarCard } from '@/components/booking/calendar-card'
import { BookingSettingsCard } from '@/components/booking/booking-settings-card'

// Fixed codes from /api/outreach/mailbox/callback; nothing from the URL is shown as-is
const MAILBOX_ERRORS: Record<string, string> = {
  denied: 'Microsoft sign-in was cancelled or refused.',
  state: "The sign-in expired or didn't match. Try connecting again.",
  access: 'Only managers can connect the sending mailbox.',
  domain: "That account isn't on the sending domain. Sign in with the getobatek.com mailbox.",
  config:
    'Set AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, AZURE_TENANT_ID and MAIL_TOKEN_KEY in .env.local, then restart npm run dev.',
  failed: 'Connecting the mailbox failed. The terminal running npm run dev has the details.',
}

// Fixed codes from /api/calendar/callback
const CALENDAR_ERRORS: Record<string, string> = {
  denied: 'Microsoft sign-in was cancelled or refused.',
  state: "The sign-in expired or didn't match. Try connecting again.",
  access: 'Only team members can connect a calendar.',
  domain: "That account isn't on obatek.net. Sign in with your obatek.net account.",
  config: 'The calendar connection isn’t set up on the server yet (Azure app or MAIL_TOKEN_KEY).',
  failed: 'Connecting the calendar failed. The server log has the details.',
}

export default function SettingsPage() {
  const searchParams = useSearchParams()
  const { isManager } = useRole()

  // Result of the Microsoft sign-in redirect
  useEffect(() => {
    const connected = searchParams.get('mailbox')
    const error = searchParams.get('mailbox_error')
    const calendar = searchParams.get('calendar')
    const calendarError = searchParams.get('calendar_error')
    if (connected === 'connected') {
      toast.success('Sending mailbox connected')
      window.history.replaceState({}, '', '/settings')
    } else if (error) {
      toast.error(MAILBOX_ERRORS[error] ?? MAILBOX_ERRORS.failed)
      window.history.replaceState({}, '', '/settings')
    } else if (calendar === 'connected') {
      toast.success('Calendar connected. Set your hours below, then tick “I take calls”.')
      window.history.replaceState({}, '', '/settings')
    } else if (calendarError) {
      toast.error(CALENDAR_ERRORS[calendarError] ?? CALENDAR_ERRORS.failed)
      window.history.replaceState({}, '', '/settings')
    }
  }, [searchParams])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="text-muted-foreground">
          {isManager ? 'Manage your team, CRM settings and integrations' : 'Your calendar and booking hours'}
        </p>
      </div>

      <CalendarCard />
      {/* Managers only; the database refuses the rest to anyone else */}
      {isManager && (
        <>
          <BookingSettingsCard />
          <TeamCard />
          <MailboxCard />
        </>
      )}
    </div>
  )
}
