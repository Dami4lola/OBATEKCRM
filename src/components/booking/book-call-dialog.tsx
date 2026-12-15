'use client'

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { addDays, format, startOfDay } from 'date-fns'
import { CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { displayName, usePeople } from '@/lib/queries/team'
import { useBookCall, useBookingHosts, useCalendarConnections, useFreeSlots } from '@/lib/queries/booking'
import type { Lead } from '@/types/database'

const AUTO = 'auto'
const WEEK_DAYS = 7

interface BookCallDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  lead: Pick<Lead, 'id' | 'contact_name' | 'company_name' | 'email'>
}

// Book a call for a lead on a host's calendar (027_booking.sql). Only free
// times are shown, and the database refuses a time someone else has just
// taken, so two people can't book the same host at once.
export function BookCallDialog({ open, onOpenChange, lead }: BookCallDialogProps) {
  const { data: hosts = [] } = useBookingHosts()
  const { data: connections = [] } = useCalendarConnections()
  const { data: people = [] } = usePeople()
  const book = useBookCall()

  const [host, setHost] = useState(AUTO)
  const [weekStart, setWeekStart] = useState(() => startOfDay(new Date()))
  const [picked, setPicked] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [attendeeName, setAttendeeName] = useState('')
  const [attendeeEmail, setAttendeeEmail] = useState('')
  const [role, setRole] = useState<'employee' | 'decision_maker'>('decision_maker')
  const [notes, setNotes] = useState('')

  useEffect(() => {
    if (!open) return
    setHost(AUTO)
    setWeekStart(startOfDay(new Date()))
    setPicked(null)
    setTitle(`OBATEK call: ${lead.company_name || lead.contact_name}`)
    setAttendeeName(lead.contact_name)
    setAttendeeEmail(lead.email ?? '')
    setRole('decision_maker')
    setNotes('')
  }, [open, lead])

  const connected = new Set(connections.filter((c) => c.status === 'connected').map((c) => c.user_id))
  const hostOptions = hosts
    .filter((h) => h.active && connected.has(h.user_id))
    .map((h) => ({ id: h.user_id, person: people.find((p) => p.id === h.user_id) }))
    .filter((h) => h.person?.role)
    .sort((a, b) => displayName(a.person!).localeCompare(displayName(b.person!)))
  const nameOf = new Map(hostOptions.map((h) => [h.id, displayName(h.person!)]))

  const from = weekStart.toISOString()
  const to = addDays(weekStart, WEEK_DAYS).toISOString()
  const { data, isLoading, error } = useFreeSlots(open ? host : null, from, to)

  const days = useMemo(() => {
    const byDay = new Map<string, { start: string; hostIds: string[] }[]>()
    for (const slot of data?.slots ?? []) {
      const key = format(new Date(slot.start), 'yyyy-MM-dd')
      byDay.set(key, [...(byDay.get(key) ?? []), slot])
    }
    return [...byDay.entries()]
  }, [data])

  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' ')
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(attendeeEmail.trim())
  const canBook = !!picked && emailOk && attendeeName.trim() !== '' && title.trim() !== '' && !book.isPending

  const onBook = async () => {
    if (!picked) return
    try {
      const result = await book.mutateAsync({
        host,
        start: picked,
        leadId: lead.id,
        title: title.trim(),
        attendeeName: attendeeName.trim(),
        attendeeEmail: attendeeEmail.trim(),
        attendeeRole: role,
        notes: notes.trim() || null,
      })
      toast.success(`Booked with ${result.hostName} for ${format(new Date(result.start), 'EEE MMM d, p')}`, {
        description: 'The invite with a Teams link is on its way to the attendee.',
      })
      onOpenChange(false)
    } catch (err) {
      const code = (err as { code?: string }).code
      if (code === 'slot_taken') {
        toast.error('Someone just booked that time. Pick another.')
        setPicked(null)
      } else {
        toast.error(err instanceof Error ? err.message : 'Booking failed')
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarPlus className="h-5 w-5" />
            Book a call
          </DialogTitle>
          <DialogDescription>
            {lead.company_name || 'No company'} · {lead.contact_name}. Times shown in {zone}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-64 space-y-1.5">
              <Label>With</Label>
              <Select
                value={host}
                onValueChange={(value) => {
                  setHost(value)
                  setPicked(null)
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>Any free host</SelectItem>
                  {hostOptions.map((h) => (
                    <SelectItem key={h.id} value={h.id}>
                      {displayName(h.person!)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous week"
                disabled={weekStart <= startOfDay(new Date())}
                onClick={() => setWeekStart((w) => addDays(w, -WEEK_DAYS))}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="w-44 text-center text-sm">
                {format(weekStart, 'MMM d')} – {format(addDays(weekStart, WEEK_DAYS - 1), 'MMM d')}
              </span>
              <Button variant="outline" size="icon" aria-label="Next week" onClick={() => setWeekStart((w) => addDays(w, WEEK_DAYS))}>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="min-h-32 rounded-md border p-3">
            {hostOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nobody takes calls yet. Hosts connect their calendar and set their hours in Settings.
              </p>
            ) : isLoading ? (
              <p className="text-sm text-muted-foreground">Reading calendars…</p>
            ) : error ? (
              <p className="text-sm text-destructive">{error.message}</p>
            ) : days.length === 0 ? (
              <p className="text-sm text-muted-foreground">No free times this week. Try the next one.</p>
            ) : (
              <div className="space-y-3">
                {days.map(([day, slots]) => (
                  <div key={day} className="space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">{format(new Date(`${day}T12:00`), 'EEEE, MMM d')}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {slots.map((slot) => (
                        <Button
                          key={slot.start}
                          type="button"
                          size="sm"
                          variant={picked === slot.start ? 'default' : 'outline'}
                          className={cn('tabular-nums')}
                          title={host === AUTO ? slot.hostIds.map((id) => nameOf.get(id) ?? 'Host').join(', ') : undefined}
                          onClick={() => setPicked(slot.start)}
                        >
                          {format(new Date(slot.start), 'p')}
                        </Button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="book-title">Title (on the invite)</Label>
              <Input id="book-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="book-name">Attendee</Label>
              <Input id="book-name" value={attendeeName} onChange={(e) => setAttendeeName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="book-email">Attendee email (gets the invite)</Label>
              <Input id="book-email" type="email" value={attendeeEmail} onChange={(e) => setAttendeeEmail(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Their role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as typeof role)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="decision_maker">Decision maker</SelectItem>
                  <SelectItem value="employee">Employee</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="book-notes">Notes for the host (not on the invite)</Label>
              <Textarea id="book-notes" rows={2} className="resize-none" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={onBook} disabled={!canBook}>
            {book.isPending
              ? 'Booking…'
              : picked
                ? `Book ${format(new Date(picked), 'EEE MMM d, p')}`
                : 'Pick a time'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
