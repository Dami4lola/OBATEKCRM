'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { CalendarClock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useRole } from '@/components/providers/role-provider'
import {
  useBookingHosts,
  useCalendarConnections,
  useDisconnectMyCalendar,
  useSaveBookingHost,
} from '@/lib/queries/booking'
import { WEEKDAYS, weeklyHoursSchema, type Weekday, type WeeklyHours } from '@/lib/booking/slots'
import type { BookingHost } from '@/types/database'

// A full page load: the route redirects to Microsoft's sign-in
const CONNECT_URL = '/api/calendar/connect'

const DAY_LABELS: Record<Weekday, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}
const DAY_ORDER: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

const ZONES = [
  'America/St_Johns',
  'America/Halifax',
  'America/Toronto',
  'America/New_York',
  'America/Winnipeg',
  'America/Chicago',
  'America/Edmonton',
  'America/Denver',
  'America/Vancouver',
  'America/Los_Angeles',
  'Europe/London',
  'Africa/Lagos',
  'UTC',
]

interface DayHours {
  on: boolean
  from: string
  to: string
}

// One range a day here; a break inside it is blocked in Outlook instead
function toDays(hours: WeeklyHours): Record<Weekday, DayHours> {
  return Object.fromEntries(
    WEEKDAYS.map((day) => {
      const ranges = hours[day] ?? []
      return [
        day,
        ranges.length
          ? { on: true, from: ranges[0]![0], to: ranges[ranges.length - 1]![1] }
          : { on: false, from: '09:00', to: '17:00' },
      ]
    })
  ) as Record<Weekday, DayHours>
}

function fromDays(days: Record<Weekday, DayHours>): WeeklyHours {
  const hours: WeeklyHours = {}
  for (const day of WEEKDAYS) if (days[day].on) hours[day] = [[days[day].from, days[day].to]]
  return hours
}

// Your own Outlook calendar and the hours people can book you
// (027_booking.sql). Every team member sees this card.
export function CalendarCard() {
  const { userId } = useRole()
  const { data: connections = [], isLoading } = useCalendarConnections()
  const { data: hosts = [] } = useBookingHosts()
  const disconnect = useDisconnectMyCalendar()

  const mine = connections.find((c) => c.user_id === userId)
  const host = hosts.find((h) => h.user_id === userId)

  const onDisconnect = async () => {
    try {
      await disconnect.mutateAsync()
      toast.success('Calendar disconnected. Nobody can book you until you reconnect it.')
    } catch {
      toast.error('Failed to disconnect the calendar')
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="h-5 w-5" />
          My calendar
        </CardTitle>
        <CardDescription>
          Connect your obatek.net Outlook calendar so the team and website visitors can book calls with you. Only
          free times inside your hours are offered; anything busy in Outlook (meetings, lunch, time off) is skipped.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : !mine ? (
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">
              No calendar connected. Sign in with your obatek.net account.
            </p>
            <Button asChild>
              <a href={CONNECT_URL}>Connect calendar</a>
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-medium">{mine.address}</span>
                {mine.status === 'connected' ? (
                  <Badge variant="secondary">Connected</Badge>
                ) : (
                  <Badge variant="destructive">Needs reconnecting</Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Connected {format(new Date(mine.connected_at), 'PP')}</p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" asChild>
                <a href={CONNECT_URL}>Reconnect</a>
              </Button>
              <Button variant="ghost" onClick={onDisconnect} disabled={disconnect.isPending}>
                Disconnect
              </Button>
            </div>
          </div>
        )}

        {mine && userId && <HoursForm key={host?.updated_at ?? 'new'} host={host} userId={userId} />}
      </CardContent>
    </Card>
  )
}

// Starts from the saved hours; remounted (key) when they change
function HoursForm({ host, userId }: { host: BookingHost | undefined; userId: string }) {
  const save = useSaveBookingHost()
  const [active, setActive] = useState(host?.active ?? false)
  const [website, setWebsite] = useState(host?.takes_website_calls ?? false)
  const [timezone, setTimezone] = useState(host?.timezone ?? 'America/Toronto')
  const [days, setDays] = useState<Record<Weekday, DayHours>>(() => {
    const parsed = weeklyHoursSchema.safeParse(host?.weekly_hours ?? {})
    return toDays(parsed.success ? parsed.data : {})
  })
  const [buffer, setBuffer] = useState(String(host?.buffer_minutes ?? 15))
  const [cap, setCap] = useState(String(host?.daily_cap ?? 4))

  const zones = useMemo(() => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone
    return [...new Set([timezone, local, ...ZONES])].filter(Boolean)
  }, [timezone])

  const setDay = (day: Weekday, change: Partial<DayHours>) => setDays((d) => ({ ...d, [day]: { ...d[day], ...change } }))

  const onSave = async () => {
    const check = weeklyHoursSchema.safeParse(fromDays(days))
    if (!check.success) {
      toast.error('Each day must end after it starts')
      return
    }
    const bufferMinutes = Number(buffer)
    const dailyCap = Number(cap)
    if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 120) {
      toast.error('The gap around calls must be 0 to 120 minutes')
      return
    }
    if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 20) {
      toast.error('Calls a day must be 1 to 20')
      return
    }
    try {
      await save.mutateAsync({
        userId,
        updates: {
          active,
          takes_website_calls: active && website,
          timezone,
          weekly_hours: check.data,
          buffer_minutes: bufferMinutes,
          daily_cap: dailyCap,
        },
      })
      toast.success('Booking hours saved')
    } catch {
      toast.error('Failed to save your booking hours')
    }
  }

  return (
    <div className="space-y-5 border-t pt-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:gap-8">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={active} onCheckedChange={(v) => setActive(v === true)} />
          I take calls
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={active && website} onCheckedChange={(v) => setWebsite(v === true)} disabled={!active} />
          Include me in website bookings
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label>Time zone</Label>
          <Select value={timezone} onValueChange={setTimezone}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {zones.map((zone) => (
                <SelectItem key={zone} value={zone}>
                  {zone.replace(/_/g, ' ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="booking-buffer">Gap around calls (minutes)</Label>
          <Input
            id="booking-buffer"
            type="number"
            min={0}
            max={120}
            value={buffer}
            onChange={(e) => setBuffer(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="booking-cap">Most calls a day</Label>
          <Input id="booking-cap" type="number" min={1} max={20} value={cap} onChange={(e) => setCap(e.target.value)} />
        </div>
      </div>

      <div className="space-y-2">
        <Label>Hours people can book</Label>
        <div className="space-y-2">
          {DAY_ORDER.map((day) => (
            <div key={day} className="flex flex-wrap items-center gap-3">
              <label className="flex w-32 items-center gap-2 text-sm">
                <Checkbox checked={days[day].on} onCheckedChange={(v) => setDay(day, { on: v === true })} />
                {DAY_LABELS[day]}
              </label>
              {days[day].on ? (
                <div className="flex items-center gap-2">
                  <Input
                    type="time"
                    className="w-32"
                    value={days[day].from}
                    onChange={(e) => setDay(day, { from: e.target.value })}
                    aria-label={`${DAY_LABELS[day]} from`}
                  />
                  <span className="text-sm text-muted-foreground">to</span>
                  <Input
                    type="time"
                    className="w-32"
                    value={days[day].to}
                    onChange={(e) => setDay(day, { to: e.target.value })}
                    aria-label={`${DAY_LABELS[day]} to`}
                  />
                </div>
              ) : (
                <span className="text-sm text-muted-foreground">Not bookable</span>
              )}
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          For a lunch break or time off, block it in Outlook: busy times are never offered.
        </p>
      </div>

      <div className="flex justify-end">
        <Button onClick={onSave} disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save booking hours'}
        </Button>
      </div>
    </div>
  )
}
