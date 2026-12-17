'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createClient } from '@/lib/supabase/client'
import type { TeamRole } from '@/types/database'

// Team members and signed-up accounts, for names on cards, the board's
// "Viewing" picker and Settings → Team (025_roles.sql)

export interface Person {
  id: string
  email: string
  name: string
  // Null: signed up but not on the team, so sees nothing
  role: TeamRole | null
  active: boolean
}

export type AssignableRole = 'manager' | 'closer' | 'setter'

export const ROLE_LABELS: Record<TeamRole, string> = {
  owner: 'Owner',
  manager: 'Manager',
  closer: 'Closer',
  setter: 'Setter',
}

export function displayName(person: Pick<Person, 'name' | 'email'>): string {
  return person.name || person.email
}

// A stage move only hands a lead to a manager when no closer is in the
// rotation (026_assign_fallback_and_pick.sql)
export function wentToManager(person: Pick<Person, 'role'>): boolean {
  return person.role === 'manager' || person.role === 'owner'
}

export function initials(person: Pick<Person, 'name' | 'email'>): string {
  const words = displayName(person).split(/[\s@._-]+/).filter(Boolean)
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
}

export function usePeople() {
  const supabase = createClient()

  return useQuery({
    queryKey: ['team'],
    queryFn: async (): Promise<Person[]> => {
      const [members, profiles] = await Promise.all([
        supabase.from('team_members').select('user_id, role, active'),
        supabase.from('profiles').select('id, email, full_name'),
      ])
      if (members.error) throw members.error
      if (profiles.error) throw profiles.error

      const byUser = new Map((members.data || []).map((m) => [m.user_id, m]))
      return (profiles.data || [])
        .map((p) => {
          const member = byUser.get(p.id)
          return {
            id: p.id,
            email: p.email,
            name: p.full_name?.trim() || '',
            role: member?.role ?? null,
            active: member?.active ?? false,
          }
        })
        .sort((a, b) => displayName(a).localeCompare(displayName(b)))
    },
    staleTime: 5 * 60 * 1000,
  })
}

// Team members only, by id
export function useTeamById() {
  const people = usePeople()
  const byId = new Map((people.data ?? []).filter((p) => p.role).map((p) => [p.id, p]))
  return { ...people, byId }
}

function useTeamMutation<T>(run: (supabase: ReturnType<typeof createClient>, input: T) => Promise<void>) {
  const supabase = createClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: T) => run(supabase, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team'] })
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}

export function useSetTeamMember() {
  return useTeamMutation<{ userId: string; role: AssignableRole }>(async (supabase, { userId, role }) => {
    const { error } = await supabase.rpc('set_team_member', { p_user_id: userId, p_role: role })
    if (error) throw error
  })
}

export function useSetMemberActive() {
  return useTeamMutation<{ userId: string; active: boolean }>(async (supabase, { userId, active }) => {
    const { error } = await supabase.rpc('set_member_active', { p_user_id: userId, p_active: active })
    if (error) throw error
  })
}

export function useRemoveTeamMember() {
  return useTeamMutation<string>(async (supabase, userId) => {
    const { error } = await supabase.rpc('remove_team_member', { p_user_id: userId })
    if (error) throw error
  })
}

export function useAssignLead() {
  return useTeamMutation<{ leadId: string; userId: string | null }>(async (supabase, { leadId, userId }) => {
    const { error } = await supabase.rpc('assign_lead', { p_lead_id: leadId, p_user_id: userId })
    if (error) throw error
  })
}

export function useShareOutUnassigned() {
  const supabase = createClient()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (): Promise<number> => {
      const { data, error } = await supabase.rpc('share_out_unassigned')
      if (error) throw error
      return data ?? 0
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team'] })
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}
