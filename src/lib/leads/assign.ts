import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'

// Who gets a batch of new leads (026_assign_fallback_and_pick.sql).
// Empty or missing: the usual setter rotation, which the database's
// insert trigger applies. Otherwise these people take turns (one person
// gets them all).
export async function withAssignees<T extends object>(
  supabase: SupabaseClient<Database>,
  rows: T[],
  assignTo?: string[] | null
): Promise<(T & { assigned_to?: string })[]> {
  if (!assignTo || assignTo.length === 0 || rows.length === 0) return rows

  const { data, error } = await supabase.rpc('pick_assignees', {
    p_user_ids: assignTo,
    p_count: rows.length,
  })
  if (error) throw error
  if (!data || data.length !== rows.length) {
    throw new Error('Could not work out who gets each lead')
  }
  return rows.map((row, i) => ({ ...row, assigned_to: data[i] }))
}

// Checks the picked people before anything paid for runs (Places,
// TheirStack): a bad pick fails here, not after the credits are spent
export async function checkAssignees(
  supabase: SupabaseClient<Database>,
  assignTo?: string[] | null
): Promise<string | null> {
  if (!assignTo || assignTo.length === 0) return null
  const { error } = await supabase.rpc('pick_assignees', { p_user_ids: assignTo, p_count: 0 })
  return error ? error.message : null
}

// For the routes' request bodies: who gets the leads, missing = rotation
export const ASSIGN_TO_MAX = 50
