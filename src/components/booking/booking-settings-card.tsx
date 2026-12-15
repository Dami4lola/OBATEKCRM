'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Globe } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { displayName, usePeople } from '@/lib/queries/team'
import type { BookingSettings } from '@/types/database'
import {
  useBookingHosts,
  useBookingSettings,
  useCalendarConnections,
  useSaveBookingHost,
  useSaveBookingSettings,
} from '@/lib/queries/booking'

const SLOT_LENGTHS = [15, 20, 30, 45, 60]

// Rules every host shares, website booking on or off, and who takes calls
// (027_booking.sql). Managers only.
export function BookingSettingsCard() {
  const { data: settings } = useBookingSettings()
  const { data: hosts = [] } = useBookingHosts()
  const { data: connections = [] } = useCalendarConnections()
  const { data: people = [] } = usePeople()
  const saveHost = useSaveBookingHost()

  const connectionOf = new Map(connections.map((c) => [c.user_id, c]))
  const rows = hosts
    .map((h) => ({ host: h, person: people.find((p) => p.id === h.user_id), connection: connectionOf.get(h.user_id) }))
    .filter((r) => r.person?.role)
    .sort((a, b) => displayName(a.person!).localeCompare(displayName(b.person!)))
  const websiteHosts = rows.filter((r) => r.host.active && r.host.takes_website_calls && r.connection?.status === 'connected')

  const toggleHost = async (userId: string, updates: { active?: boolean; takes_website_calls?: boolean }) => {
    try {
      await saveHost.mutateAsync({ userId, updates })
    } catch {
      toast.error('Failed to change that host')
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Globe className="h-5 w-5" />
          Booking calls
        </CardTitle>
        <CardDescription>
          How long calls are, how far ahead people can book, and whether visitors can book on www.obatek.net. Website
          calls go to whichever host below is free, fewest recent website calls first.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {settings ? (
          <RulesForm key={settings.updated_at} settings={settings} noWebsiteHosts={websiteHosts.length === 0} />
        ) : (
          <p className="text-sm text-muted-foreground">Loading…</p>
        )}

        <div className="space-y-2 border-t pt-5">
          <Label>Hosts</Label>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nobody has connected a calendar yet. Each host connects theirs under My calendar.
            </p>
          ) : (
            <div className="divide-y rounded-md border">
              {rows.map(({ host, person, connection }) => (
                <div key={host.user_id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="space-y-0.5">
                    <div className="text-sm font-medium">{displayName(person!)}</div>
                    <div className="text-xs text-muted-foreground">
                      {connection ? connection.address : 'No calendar'} · {host.timezone.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    {connection?.status === 'connected' ? (
                      <Badge variant="secondary">Calendar connected</Badge>
                    ) : (
                      <Badge variant="destructive">{connection ? 'Needs reconnecting' : 'Not connected'}</Badge>
                    )}
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={host.active}
                        onCheckedChange={(v) => toggleHost(host.user_id, { active: v === true })}
                      />
                      Takes calls
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={host.takes_website_calls}
                        disabled={!host.active}
                        onCheckedChange={(v) => toggleHost(host.user_id, { takes_website_calls: v === true })}
                      />
                      Website
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

// Starts from the saved settings; remounted (key) when they change
function RulesForm({ settings, noWebsiteHosts }: { settings: BookingSettings; noWebsiteHosts: boolean }) {
  const saveSettings = useSaveBookingSettings()
  const [websiteEnabled, setWebsiteEnabled] = useState(settings.website_enabled)
  const [slotMinutes, setSlotMinutes] = useState(String(settings.slot_minutes))
  const [notice, setNotice] = useState(String(settings.min_notice_hours))
  const [daysAhead, setDaysAhead] = useState(String(settings.max_days_ahead))

  const onSave = async () => {
    const minNotice = Number(notice)
    const maxDays = Number(daysAhead)
    if (!Number.isInteger(minNotice) || minNotice < 0 || minNotice > 336) {
      toast.error('Notice must be 0 to 336 hours')
      return
    }
    if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 90) {
      toast.error('Days ahead must be 1 to 90')
      return
    }
    try {
      await saveSettings.mutateAsync({
        website_enabled: websiteEnabled,
        slot_minutes: Number(slotMinutes),
        min_notice_hours: minNotice,
        max_days_ahead: maxDays,
      })
      toast.success('Booking settings saved')
    } catch {
      toast.error('Failed to save the booking settings')
    }
  }

  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={websiteEnabled} onCheckedChange={(v) => setWebsiteEnabled(v === true)} />
        Visitors can book on the website
      </label>
      {websiteEnabled && noWebsiteHosts && (
        <p className="text-sm text-destructive">
          Nobody takes website calls yet, so the website will keep showing its request form.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label>Call length</Label>
          <Select value={slotMinutes} onValueChange={setSlotMinutes}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SLOT_LENGTHS.map((m) => (
                <SelectItem key={m} value={String(m)}>
                  {m} minutes
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="booking-notice">Website notice (hours)</Label>
          <Input id="booking-notice" type="number" min={0} max={336} value={notice} onChange={(e) => setNotice(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="booking-ahead">Days ahead</Label>
          <Input id="booking-ahead" type="number" min={1} max={90} value={daysAhead} onChange={(e) => setDaysAhead(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">The team can book from 15 minutes ahead; the notice applies to website visitors.</p>
      <div className="flex justify-end">
        <Button onClick={onSave} disabled={saveSettings.isPending}>
          {saveSettings.isPending ? 'Saving…' : 'Save booking settings'}
        </Button>
      </div>
    </div>
  )
}
