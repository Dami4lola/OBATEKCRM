import { NextRequest, NextResponse } from 'next/server'
import { requireTeamMember } from '@/lib/api/guards'
import { bookMeeting } from '@/lib/booking/book'
import { teamBookingSchema } from '@/lib/booking/requests'
import { bookingDeps } from '@/lib/booking/server'

export const dynamic = 'force-dynamic'

// A team member books a call for a lead they can change (025_roles.sql)
export async function POST(request: NextRequest) {
  const guard = await requireTeamMember()
  if (!guard.ok) return guard.response
  const { supabase, user } = guard

  const parsed = teamBookingSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Check the form', fields: parsed.error.issues.map((i) => i.path.join('.')) }, { status: 422 })
  }
  const body = parsed.data

  const { data: canEdit, error: canEditError } = await supabase.rpc('can_edit_lead', { p_lead_id: body.leadId })
  if (canEditError || !canEdit) {
    return NextResponse.json({ error: "You can't book calls for this lead" }, { status: 403 })
  }

  const { data: me } = await supabase.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle()

  try {
    const result = await bookMeeting(bookingDeps(supabase), {
      host: body.host,
      start: body.start,
      source: 'setter',
      bookedBy: user.id,
      bookedByName: me?.full_name?.trim() || me?.email || undefined,
      attendee: { name: body.attendeeName, email: body.attendeeEmail, role: body.attendeeRole ?? null },
      title: body.title,
      leadId: body.leadId,
      notes: body.notes || null,
    })
    if (result.ok) return NextResponse.json(result, { status: 201 })
    const status = { slot_taken: 409, not_bookable: 409, not_allowed: 403, unavailable: 503 }[result.reason]
    return NextResponse.json({ error: result.message, code: result.reason }, { status })
  } catch (error) {
    console.error('Booking:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Booking failed. Try again.' }, { status: 500 })
  }
}
