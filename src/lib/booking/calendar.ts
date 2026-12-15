import 'server-only'
import { createHash, randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { checkTokenKey, decryptToken, encryptToken } from '@/lib/email/token-crypto'
import type { Interval } from './slots'
import { CalendarError, type CalendarApi, type NewCalendarEvent } from './types'

// Each host's own obatek.net Outlook calendar (027_booking.sql). Delegated
// access: the host signs in once in Settings. Refresh tokens are stored
// encrypted with MAIL_TOKEN_KEY, like the sending mailbox; access tokens
// stay in this process's memory and are never logged or sent to a browser.
// Kept apart from src/lib/email/mailbox.ts on purpose: that login is the
// cold-outreach mailbox on another domain, with other permissions.

type Crm = SupabaseClient<Database>

export const CALENDAR_SCOPES = ['openid', 'offline_access', 'User.Read', 'Calendars.ReadWrite']
export const CALENDAR_OAUTH_COOKIE = 'obatek_calendar_oauth'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const TIMEOUT_MS = 15_000

// Client calls belong on the business domain, never the outreach one
export function calendarDomain(): string {
  return (process.env.BOOKING_CALENDAR_DOMAIN || 'obatek.net').trim().toLowerCase()
}

// Its own app registration when obatek.net is in another Microsoft tenant;
// otherwise the outreach app's
function azureConfig() {
  const clientId = process.env.CALENDAR_AZURE_CLIENT_ID || process.env.AZURE_CLIENT_ID
  const clientSecret = process.env.CALENDAR_AZURE_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET
  const tenantId = process.env.CALENDAR_AZURE_TENANT_ID || process.env.AZURE_TENANT_ID
  if (!clientId || !clientSecret || !tenantId) {
    throw new CalendarError('Set AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and AZURE_TENANT_ID (or the CALENDAR_AZURE_* ones)')
  }
  return { clientId, clientSecret, tenantId }
}

export function calendarRedirectUri(): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  return `${appUrl.replace(/\/$/, '')}/api/calendar/callback`
}

// ---------- connecting ----------

export function newCalendarAuthRequest(): { url: string; state: string; verifier: string } {
  const { clientId, tenantId } = azureConfig()
  try {
    checkTokenKey()
  } catch (error) {
    throw new CalendarError(error instanceof Error ? error.message : 'MAIL_TOKEN_KEY is not set')
  }
  const state = randomBytes(24).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: calendarRedirectUri(),
    response_mode: 'query',
    scope: CALENDAR_SCOPES.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  })
  const url = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize?${params.toString()}`
  return { url, state, verifier }
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
}

class TokenEndpointError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message)
  }
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret, tenantId } = azureConfig()
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      scope: CALENDAR_SCOPES.join(' '),
      ...params,
    }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || typeof data?.access_token !== 'string') {
    const code = typeof data?.error === 'string' ? data.error : null
    // First line only: Microsoft appends trace and correlation ids
    const detail =
      typeof data?.error_description === 'string' ? data.error_description.split(/\r?\n/)[0] : `HTTP ${response.status}`
    throw new TokenEndpointError(`Microsoft login: ${detail}`, code)
  }
  return data as TokenResponse
}

export async function exchangeCalendarCode(code: string, verifier: string) {
  const tokens = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: calendarRedirectUri(),
    code_verifier: verifier,
  })
  if (!tokens.refresh_token) {
    throw new CalendarError('Microsoft returned no refresh token. Check the app has the offline_access permission.')
  }
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token }
}

// The signed-in account's address
export async function signedInAddress(accessToken: string): Promise<string> {
  const response = await fetch(`${GRAPH}/me?$select=mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = await response.json().catch(() => ({}))
  const address = (data?.mail || data?.userPrincipalName || '').toString().trim().toLowerCase()
  if (!response.ok || !address) throw new CalendarError('Could not read the signed-in account from Microsoft')
  return address
}

export async function saveMyCalendar(crm: Crm, address: string, refreshToken: string): Promise<void> {
  const { error } = await crm.rpc('connect_my_calendar', {
    p_address: address,
    p_refresh_token_enc: encryptToken(refreshToken),
  })
  if (error) throw error
}

// ---------- using it (the admin client: any host's calendar) ----------

const tokens = new Map<string, { accessToken: string; expiresAt: number }>()
const refreshing = new Map<string, Promise<{ accessToken: string; expiresAt: number }>>()

export function forgetCalendarAccess(hostId?: string): void {
  if (hostId) tokens.delete(hostId)
  else tokens.clear()
}

async function refreshAccessToken(admin: Crm, hostId: string, refreshTokenEnc: string) {
  const refreshToken = decryptToken(refreshTokenEnc)
  let fresh: TokenResponse
  try {
    fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken })
  } catch (error) {
    if (error instanceof TokenEndpointError && error.code === 'invalid_grant') {
      await admin.rpc('update_calendar_connection', { p_user_id: hostId, p_status: 'needs_reconnect' })
      throw new CalendarError('Microsoft rejected the saved calendar login. The host must reconnect it in Settings.', true)
    }
    throw error
  }
  // Microsoft rotates refresh tokens; keep the newest
  if (fresh.refresh_token && fresh.refresh_token !== refreshToken) {
    const { error } = await admin.rpc('update_calendar_connection', {
      p_user_id: hostId,
      p_refresh_token_enc: encryptToken(fresh.refresh_token),
    })
    if (error) throw error
  }
  return { accessToken: fresh.access_token, expiresAt: Date.now() + fresh.expires_in * 1000 }
}

async function accessTokenFor(admin: Crm, hostId: string): Promise<string> {
  const cached = tokens.get(hostId)
  if (cached && cached.expiresAt > Date.now() + 120_000) return cached.accessToken

  const { data, error } = await admin.rpc('get_calendar_secret', { p_user_id: hostId })
  if (error) throw error
  const row = data?.[0]
  if (!row) throw new CalendarError('This host has no calendar connected')
  if (row.status === 'needs_reconnect') throw new CalendarError('This host must reconnect their calendar in Settings', true)

  // One refresh per host at a time
  let pending = refreshing.get(hostId)
  if (!pending) {
    pending = refreshAccessToken(admin, hostId, row.refresh_token_enc).finally(() => refreshing.delete(hostId))
    refreshing.set(hostId, pending)
  }
  const fresh = await pending
  tokens.set(hostId, fresh)
  return fresh.accessToken
}

async function graph(admin: Crm, hostId: string, path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const accessToken = await accessTokenFor(admin, hostId)
  const response = await fetch(path.startsWith('https://') ? path : `${GRAPH}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Prefer: 'outlook.timezone="UTC"',
      ...init.headers,
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  // A token revoked early: refresh once
  if (response.status === 401 && !retried) {
    tokens.delete(hostId)
    return graph(admin, hostId, path, init, true)
  }
  return response
}

async function graphError(response: Response, what: string): Promise<CalendarError> {
  const data = await response.json().catch(() => ({}))
  const message = typeof data?.error?.message === 'string' ? data.error.message.split(/\r?\n/)[0] : `HTTP ${response.status}`
  return new CalendarError(`${what}: ${message}`)
}

// Graph's dateTime in UTC has no zone suffix
function utc(dateTime: string): number {
  return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(dateTime) ? dateTime : `${dateTime}Z`)
}

// Showing as free or "working elsewhere" doesn't block a call
const NOT_BUSY = new Set(['free', 'workingElsewhere'])

export function graphCalendar(admin: Crm): CalendarApi {
  return {
    async busy(hostId, from, to) {
      const params = new URLSearchParams({
        startDateTime: new Date(from).toISOString(),
        endDateTime: new Date(to).toISOString(),
        $select: 'start,end,showAs,isCancelled',
        $top: '250',
      })
      const intervals: Interval[] = []
      let next: string | null = `/me/calendarView?${params.toString()}`
      for (let page = 0; next && page < 20; page++) {
        const response = await graph(admin, hostId, next)
        if (!response.ok) throw await graphError(response, 'Reading the calendar')
        const data = await response.json()
        for (const event of data.value ?? []) {
          if (event.isCancelled || NOT_BUSY.has(event.showAs)) continue
          intervals.push({ start: utc(event.start.dateTime), end: utc(event.end.dateTime) })
        }
        next = typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : null
      }
      return intervals
    },

    async createEvent(hostId, event: NewCalendarEvent) {
      const response = await graph(admin, hostId, '/me/events', {
        method: 'POST',
        body: JSON.stringify({
          subject: event.subject,
          body: { contentType: 'text', content: event.body },
          start: { dateTime: new Date(event.start).toISOString().replace('Z', ''), timeZone: 'UTC' },
          end: { dateTime: new Date(event.end).toISOString().replace('Z', ''), timeZone: 'UTC' },
          attendees: [{ emailAddress: { address: event.attendee.email, name: event.attendee.name }, type: 'required' }],
          isOnlineMeeting: true,
          onlineMeetingProvider: 'teamsForBusiness',
          allowNewTimeProposals: false,
          transactionId: event.transactionId,
        }),
      })
      if (!response.ok) throw await graphError(response, 'Creating the calendar event')
      const data = await response.json()
      return { id: data.id as string, joinUrl: (data.onlineMeeting?.joinUrl as string | undefined) ?? null }
    },

    async cancelEvent(hostId, eventId, comment) {
      const response = await graph(admin, hostId, `/me/events/${encodeURIComponent(eventId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ comment }),
      })
      if (response.status === 404) return
      if (!response.ok) throw await graphError(response, 'Cancelling the calendar event')
    },

    async eventIsLive(hostId, eventId) {
      const response = await graph(admin, hostId, `/me/events/${encodeURIComponent(eventId)}?$select=isCancelled`)
      if (response.status === 404) return false
      if (!response.ok) throw await graphError(response, 'Reading the calendar event')
      const data = await response.json()
      return !data.isCancelled
    },
  }
}
