import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { createAdminClient } from '@/lib/supabase/admin'
import type { BookingDeps } from './book'
import { graphCalendar } from './calendar'
import { supabaseBookingStore } from './store'

// The real booking dependencies. `user`: the signed-in team member's
// client, so their booking is inserted under their lead permissions.
export function bookingDeps(user?: SupabaseClient<Database>): BookingDeps {
  const admin = createAdminClient()
  return {
    store: supabaseBookingStore(admin, user),
    calendar: graphCalendar(admin),
    now: Date.now,
  }
}
