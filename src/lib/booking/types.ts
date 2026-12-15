import type { Interval } from './slots'

// What booking needs from each host's Outlook calendar. The real one is
// graphCalendar() in calendar.ts; tests pass a fake.
export interface NewCalendarEvent {
  // The meeting's id: Microsoft ignores a repeat with the same one
  transactionId: string
  subject: string
  body: string
  start: number
  end: number
  attendee: { name: string; email: string }
}

export interface CalendarApi {
  // Times the host isn't free (Outlook's "busy", "tentative", "away")
  busy(hostId: string, from: number, to: number): Promise<Interval[]>
  createEvent(hostId: string, event: NewCalendarEvent): Promise<{ id: string; joinUrl: string | null }>
  // Emails the attendee; an event that's already gone is fine
  cancelEvent(hostId: string, eventId: string, comment: string): Promise<void>
  // False when the event was deleted or cancelled in Outlook
  eventIsLive(hostId: string, eventId: string): Promise<boolean>
}

export class CalendarError extends Error {
  constructor(
    message: string,
    // The saved login no longer works: the host must reconnect in Settings
    readonly needsReconnect = false
  ) {
    super(message)
  }
}
