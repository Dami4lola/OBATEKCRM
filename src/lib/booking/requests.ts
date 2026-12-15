import { z } from 'zod'

// Request bodies and limits for the booking routes. No server-only
// imports, so tests can use them directly.

const startSchema = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value))

// The website's booking modal (site/src/components/react/BookingModal.tsx);
// limits match its Zod schema, with room to spare
export const publicBookingSchema = z.object({
  start: startSchema,
  name: z.string().trim().min(2).max(200),
  email: z.email().max(254),
  company: z.string().trim().min(2).max(200),
  phone: z.string().trim().max(50).optional().nullable(),
  message: z.string().trim().min(10).max(5000),
  page: z.string().trim().max(500).optional().nullable(),
  // The honeypot: a person never ticks it
  botcheck: z.union([z.boolean(), z.string()]).optional().nullable(),
})
export type PublicBooking = z.infer<typeof publicBookingSchema>

export function isBot(botcheck: PublicBooking['botcheck']): boolean {
  return botcheck === true || (typeof botcheck === 'string' && botcheck !== '' && botcheck !== 'false')
}

// The team's booking screen
export const teamBookingSchema = z.object({
  // A host's id, or 'auto' for whoever is free
  host: z.union([z.uuid(), z.literal('auto')]),
  start: startSchema,
  leadId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  attendeeName: z.string().trim().min(1).max(200),
  attendeeEmail: z.email().max(254),
  attendeeRole: z.enum(['employee', 'decision_maker']).optional().nullable(),
  notes: z.string().trim().max(5000).optional().nullable(),
})

// ?from=&to= as ISO times; a missing or bad value means "from now" / "as far as allowed"
export function rangeFrom(params: URLSearchParams, now: number): { from: number; to: number } {
  const from = Date.parse(params.get('from') ?? '')
  const to = Date.parse(params.get('to') ?? '')
  return {
    from: Number.isFinite(from) ? from : now,
    to: Number.isFinite(to) ? to : now + 90 * 24 * 60 * 60_000,
  }
}

// Per-visitor limit for the website's booking POST, in this process's
// memory (one CRM instance). Sliding window.
export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>()
  return (key: string, now = Date.now()): boolean => {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
    if (recent.length >= limit) {
      hits.set(key, recent)
      return false
    }
    recent.push(now)
    hits.set(key, recent)
    // Keep the map small
    if (hits.size > 10_000) {
      for (const [k, times] of hits) if (times.every((t) => now - t >= windowMs)) hits.delete(k)
    }
    return true
  }
}
