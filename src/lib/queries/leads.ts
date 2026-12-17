'use client'

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createClient } from '@/lib/supabase/client'
import type { LeadKey } from '@/lib/import/duplicates'
import { withAssignees } from '@/lib/leads/assign'
import type { Lead, LeadInsert, LeadUpdate } from '@/types/database'

const KEY_PAGE_SIZE = 1000

// The signed-in user's id, for records like who ticked "CASL basis confirmed"
export async function fetchCurrentUserId(): Promise<string | null> {
  const {
    data: { user },
  } = await createClient().auth.getUser()
  return user?.id ?? null
}

// Email, name and company of every lead, for the import's duplicate check.
// Read a page at a time: the API returns 1,000 rows at most.
export async function fetchLeadKeys(): Promise<LeadKey[]> {
  const supabase = createClient()
  const keys: LeadKey[] = []
  for (let from = 0; ; from += KEY_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('leads')
      .select('email, contact_name, company_name')
      .order('id', { ascending: true })
      .range(from, from + KEY_PAGE_SIZE - 1)
    if (error) throw error
    keys.push(...(data || []))
    if (!data || data.length < KEY_PAGE_SIZE) return keys
  }
}

export function useLeads() {
  const supabase = createClient()

  return useQuery({
    queryKey: ['leads'],
    queryFn: async (): Promise<Lead[]> => {
      const { data, error } = await supabase
        .from('leads')
        .select('*')
        .order('position_index', { ascending: true })

      if (error) throw error
      return data || []
    },
  })
}

export function useLeadsByStage(stageId: string) {
  const supabase = createClient()

  return useQuery({
    queryKey: ['leads', stageId],
    queryFn: async (): Promise<Lead[]> => {
      const { data, error } = await supabase
        .from('leads')
        .select('*')
        .eq('stage_id', stageId)
        .order('position_index', { ascending: true })

      if (error) throw error
      return data || []
    },
  })
}

export function useCreateLead() {
  const supabase = createClient()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (lead: LeadInsert): Promise<Lead> => {
      // Get the max position_index for the stage
      const { data: existingLeads } = await supabase
        .from('leads')
        .select('position_index')
        .eq('stage_id', lead.stage_id)
        .order('position_index', { ascending: false })
        .limit(1)

      const maxPosition = existingLeads?.[0]?.position_index ?? -1

      const { data, error } = await supabase
        .from('leads')
        .insert({
          ...lead,
          position_index: maxPosition + 1,
        })
        .select()
        .single()

      if (error) throw error
      return data
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}

export function useUpdateLead() {
  const supabase = createClient()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      id,
      updates,
    }: {
      id: string
      updates: LeadUpdate
    }): Promise<void> => {
      // No .select(): a setter moving a lead into Qualified hands it to a
      // closer (025_roles.sql), and asking for the row back would then be
      // refused because the setter can no longer see it
      const { error } = await supabase
        .from('leads')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('id', id)

      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] })
      // Meeting tiles show the lead's company, and meetings cascade on delete
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
    },
  })
}

export function useDeleteLead() {
  const supabase = createClient()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const { error } = await supabase.from('leads').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] })
      // Meeting tiles show the lead's company, and meetings cascade on delete
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
    },
  })
}

// Use the move_lead RPC function for atomic drag-drop reordering
// This handles all position shifting in a single database call
export function useMoveLead() {
  const supabase = createClient()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      leadId,
      newStageId,
      newPosition,
    }: {
      leadId: string
      newStageId: string
      // Null: the end of the column
      newPosition: number | null
    }): Promise<string | null> => {
      const { data, error } = await supabase.rpc('move_lead', {
        p_lead_id: leadId,
        p_new_stage_id: newStageId,
        p_new_position: newPosition,
      })

      if (error) throw error
      // Who has the lead now: a move into Qualified hands it to a closer
      return data ?? null
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}

// Bulk create leads for import functionality
export function useBulkCreateLeads() {
  const supabase = createClient()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      stageId,
      leads,
      assignTo,
    }: {
      stageId: string
      leads: Omit<LeadInsert, 'stage_id' | 'position_index'>[]
      // Who gets them; empty or missing = the setter rotation
      assignTo?: string[]
    }): Promise<Lead[]> => {
      // Get the max position_index for the stage
      const { data: existingLeads } = await supabase
        .from('leads')
        .select('position_index')
        .eq('stage_id', stageId)
        .order('position_index', { ascending: false })
        .limit(1)

      let maxPosition = existingLeads?.[0]?.position_index ?? -1

      // Assign incremental position_index to each lead
      const owned = await withAssignees(supabase, leads, assignTo)
      const leadsWithPosition = owned.map((lead) => ({
        ...lead,
        stage_id: stageId,
        position_index: ++maxPosition,
      }))

      const { data, error } = await supabase
        .from('leads')
        .insert(leadsWithPosition)
        .select()

      if (error) throw error
      return data
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] })
    },
  })
}
