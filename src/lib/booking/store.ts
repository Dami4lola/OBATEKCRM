import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import type { BookingStore, HostRecord, InsertResult } from './book'
import { isTimeZone, weeklyHoursSchema } from './slots'

type Crm = SupabaseClient<Database>

const ms = (iso: string) => Date.parse(iso)
const iso = (ms: number) => new Date(ms).toISOString()

// The booking store on Supabase. Reads and the server's writes use the
// admin client; a team member's booking is inserted with their own client
// (`user`), so the lead permissions of 025_roles.sql apply to it.
export function supabaseBookingStore(admin: Crm, user?: Crm): BookingStore {
  return {
    async settings() {
      const { data, error } = await admin.from('booking_settings').select('*').maybeSingle()
      if (error) throw error
      return {
        websiteEnabled: data?.website_enabled ?? false,
        slotMinutes: data?.slot_minutes ?? 30,
        minNoticeHours: data?.min_notice_hours ?? 24,
        maxDaysAhead: data?.max_days_ahead ?? 21,
      }
    },

    async hosts(ids) {
      let query = admin.from('booking_hosts').select('*').eq('active', true)
      if (ids) query = query.in('user_id', ids)
      const { data: hosts, error } = await query
      if (error) throw error
      if (!hosts?.length) return []
      const userIds = hosts.map((h) => h.user_id)

      const [members, connections, profiles] = await Promise.all([
        admin.from('team_members').select('user_id').in('user_id', userIds),
        admin.from('calendar_connections').select('user_id, status').in('user_id', userIds),
        admin.from('profiles').select('id, email, full_name').in('id', userIds),
      ])
      if (members.error) throw members.error
      if (connections.error) throw connections.error
      if (profiles.error) throw profiles.error

      const onTeam = new Set((members.data ?? []).map((m) => m.user_id))
      const connected = new Set(
        ((connections.data ?? []) as { user_id: string; status: string }[])
          .filter((c) => c.status === 'connected')
          .map((c) => c.user_id)
      )
      const names = new Map((profiles.data ?? []).map((p) => [p.id, p.full_name?.trim() || p.email]))

      return hosts
        .filter((h) => onTeam.has(h.user_id) && connected.has(h.user_id))
        .map((h): HostRecord => {
          const hours = weeklyHoursSchema.safeParse(h.weekly_hours)
          return {
            userId: h.user_id,
            name: names.get(h.user_id) ?? 'OBATEK',
            timezone: isTimeZone(h.timezone) ? h.timezone : 'America/Toronto',
            weeklyHours: hours.success ? hours.data : {},
            bufferMinutes: h.buffer_minutes,
            dailyCap: h.daily_cap,
            takesWebsiteCalls: h.takes_website_calls,
          }
        })
    },

    async bookedCalls(hostIds, from, to) {
      if (hostIds.length === 0) return []
      const { data, error } = await admin
        .from('meetings')
        .select('host_id, meeting_date, blocked_until')
        .eq('status', 'booked')
        .in('host_id', hostIds)
        .gte('meeting_date', iso(from))
        .lt('meeting_date', iso(to))
      if (error) throw error
      return (data ?? [])
        .filter((m) => m.host_id && m.blocked_until)
        .map((m) => ({ hostId: m.host_id!, start: ms(m.meeting_date), blockedUntil: ms(m.blocked_until!) }))
    },

    async callLoad(hostIds, since, onlyWebsite) {
      const load = new Map<string, { count: number; last: number }>()
      if (hostIds.length === 0) return load
      let query = admin
        .from('meetings')
        .select('host_id, created_at')
        .eq('status', 'booked')
        .in('host_id', hostIds)
        .gte('created_at', iso(since))
      if (onlyWebsite) query = query.eq('source', 'website')
      const { data, error } = await query
      if (error) throw error
      for (const m of data ?? []) {
        if (!m.host_id) continue
        const entry = load.get(m.host_id) ?? { count: 0, last: 0 }
        entry.count += 1
        entry.last = Math.max(entry.last, ms(m.created_at))
        load.set(m.host_id, entry)
      }
      return load
    },

    async recordWebsiteLead(lead) {
      const { data, error } = await admin.rpc('record_website_lead', { p: { form: 'booking', ...lead } })
      if (error) throw error
      return data as string
    },

    async assignLeadIfUnowned(leadId, hostId) {
      const { error } = await admin.from('leads').update({ assigned_to: hostId }).eq('id', leadId).is('assigned_to', null)
      if (error) throw error
    },

    async insertMeeting(row): Promise<InsertResult> {
      const { data, error } = await (user ?? admin).from('meetings').insert(row).select('id').single()
      if (!error) return { ok: true, id: data.id }
      if (error.code === '23P01') return { ok: false, code: 'overlap' }
      if (error.code === '40P01') return { ok: false, code: 'deadlock' }
      if (error.code === '42501') return { ok: false, code: 'denied' }
      throw error
    },

    async conflictingCalls(hostId, start, blockedUntil) {
      const { data, error } = await admin
        .from('meetings')
        .select('id, outlook_event_id')
        .eq('host_id', hostId)
        .eq('status', 'booked')
        .lt('meeting_date', iso(blockedUntil))
        .gt('blocked_until', iso(start))
      if (error) throw error
      return (data ?? []).map((m) => ({ id: m.id, outlookEventId: m.outlook_event_id }))
    },

    async markCancelled(meetingId) {
      const { error } = await admin.from('meetings').update({ status: 'cancelled' }).eq('id', meetingId)
      if (error) throw error
    },

    async deleteMeeting(meetingId) {
      const { error } = await admin.from('meetings').delete().eq('id', meetingId)
      if (error) throw error
    },

    async saveEvent(meetingId, eventId, joinUrl) {
      const { error } = await admin
        .from('meetings')
        .update({ outlook_event_id: eventId, join_url: joinUrl })
        .eq('id', meetingId)
      if (error) throw error
    },

    async addActivity(leadId, title, description) {
      const { error } = await admin.from('activities').insert({ lead_id: leadId, type: 'meeting', title, description })
      if (error) throw error
    },

    async meeting(meetingId) {
      const { data, error } = await admin
        .from('meetings')
        .select('id, lead_id, host_id, status, meeting_date, outlook_event_id')
        .eq('id', meetingId)
        .maybeSingle()
      if (error) throw error
      if (!data) return null
      return {
        id: data.id,
        leadId: data.lead_id,
        hostId: data.host_id,
        status: data.status,
        start: ms(data.meeting_date),
        outlookEventId: data.outlook_event_id,
      }
    },

    async upcomingWebsiteCall(email, now) {
      const { data, error } = await admin
        .from('meetings')
        .select('meeting_date, leads!inner(email)')
        .eq('source', 'website')
        .eq('status', 'booked')
        .gt('meeting_date', iso(now))
        .eq('leads.email', email.trim().toLowerCase())
        .order('meeting_date', { ascending: true })
        .limit(1)
      if (error) throw error
      return data?.[0] ? ms(data[0].meeting_date) : null
    },
  }
}
