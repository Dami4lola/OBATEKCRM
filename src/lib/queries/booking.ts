'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createClient } from '@/lib/supabase/client'
import type { BookingHost, BookingSettings, Database } from '@/types/database'

// Calendars, hosts and booking calls (027_booking.sql). Free times and
// bookings go through /api/booking, which reads the Outlook calendars.

type HostUpdate = Database['public']['Tables']['booking_hosts']['Update']
type SettingsUpdate = Database['public']['Tables']['booking_settings']['Update']

export interface CalendarConnection {
  user_id: string
  address: string
  status: 'connected' | 'needs_reconnect'
  connected_at: string
}

async function apiError(response: Response, fallback: string): Promise<Error> {
  const data = await response.json().catch(() => ({}))
  const error = new Error(typeof data?.error === 'string' ? data.error : fallback)
  ;(error as Error & { code?: string }).code = typeof data?.code === 'string' ? data.code : undefined
  return error
}

export function useCalendarConnections() {
  const supabase = createClient()
  return useQuery({
    queryKey: ['booking', 'calendars'],
    queryFn: async (): Promise<CalendarConnection[]> => {
      const { data, error } = await supabase.rpc('calendar_connection_status')
      if (error) throw error
      return (data ?? []) as CalendarConnection[]
    },
  })
}

export function useDisconnectMyCalendar() {
  const supabase = createClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('disconnect_my_calendar')
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['booking'] }),
  })
}

export function useBookingHosts() {
  const supabase = createClient()
  return useQuery({
    queryKey: ['booking', 'hosts'],
    queryFn: async (): Promise<BookingHost[]> => {
      const { data, error } = await supabase.from('booking_hosts').select('*')
      if (error) throw error
      return data ?? []
    },
  })
}

export function useSaveBookingHost() {
  const supabase = createClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ userId, updates }: { userId: string; updates: HostUpdate }) => {
      const { error } = await supabase
        .from('booking_hosts')
        .upsert({ ...updates, user_id: userId, updated_at: new Date().toISOString() })
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['booking'] }),
  })
}

export function useBookingSettings() {
  const supabase = createClient()
  return useQuery({
    queryKey: ['booking', 'settings'],
    queryFn: async (): Promise<BookingSettings | null> => {
      const { data, error } = await supabase.from('booking_settings').select('*').maybeSingle()
      if (error) throw error
      return data
    },
  })
}

export function useSaveBookingSettings() {
  const supabase = createClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (updates: SettingsUpdate) => {
      const { error } = await supabase
        .from('booking_settings')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('id', true)
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['booking'] }),
  })
}

export interface FreeSlot {
  start: string
  hostIds: string[]
}

// host: a host's id, or 'auto' for everyone who takes calls
export function useFreeSlots(host: string | null, from: string, to: string) {
  return useQuery({
    queryKey: ['booking', 'slots', host, from, to],
    enabled: !!host,
    queryFn: async (): Promise<{ slotMinutes: number; slots: FreeSlot[] }> => {
      const params = new URLSearchParams({ host: host!, from, to })
      const response = await fetch(`/api/booking/slots?${params.toString()}`)
      if (!response.ok) throw await apiError(response, 'Could not read the calendars')
      return response.json()
    },
    staleTime: 30_000,
  })
}

export interface BookCallInput {
  host: string
  start: string
  leadId: string
  title: string
  attendeeName: string
  attendeeEmail: string
  attendeeRole?: 'employee' | 'decision_maker' | null
  notes?: string | null
}

export interface BookCallResult {
  meetingId: string
  hostId: string
  hostName: string
  start: number
  end: number
  joinUrl: string | null
}

export function useBookCall() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: BookCallInput): Promise<BookCallResult> => {
      const response = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      if (!response.ok) throw await apiError(response, 'Booking failed')
      return response.json()
    },
    // Taken or not, the free times have changed
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['booking', 'slots'] })
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}

export function useCancelBookedCall() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (meetingId: string) => {
      const response = await fetch(`/api/booking/${encodeURIComponent(meetingId)}/cancel`, { method: 'POST' })
      if (!response.ok) throw await apiError(response, 'Cancelling failed')
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['booking', 'slots'] })
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}
