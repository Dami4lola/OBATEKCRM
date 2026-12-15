import { NextRequest, NextResponse } from 'next/server'
import { requireTeamMember } from '@/lib/api/guards'
import { cancelMeeting } from '@/lib/booking/book'
import { bookingDeps } from '@/lib/booking/server'

export const dynamic = 'force-dynamic'

// Cancels a booked call: off the host's Outlook calendar (Outlook emails
// the attendee), and the time is free again. Whoever can change the lead.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireTeamMember()
  if (!guard.ok) return guard.response
  const { supabase, user } = guard
  const { id } = await params

  // Read as the user: a meeting they can't see doesn't exist for them
  const { data: meeting } = await supabase.from('meetings').select('id, lead_id').eq('id', id).maybeSingle()
  if (!meeting) return NextResponse.json({ error: 'No such meeting' }, { status: 404 })

  const { data: canEdit } = await supabase.rpc('can_edit_lead', { p_lead_id: meeting.lead_id })
  if (!canEdit) return NextResponse.json({ error: "You can't change this lead's calls" }, { status: 403 })

  const { data: me } = await supabase.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle()
  try {
    const result = await cancelMeeting(bookingDeps(), id, me?.full_name?.trim() || me?.email || 'the team')
    if (!result.ok) return NextResponse.json({ error: result.message }, { status: 503 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Cancel booking:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Cancelling failed. Try again.' }, { status: 500 })
  }
}
