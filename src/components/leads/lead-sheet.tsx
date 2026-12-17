'use client'

import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { format } from 'date-fns'
import {
  Trash2,
  Mail,
  Phone,
  Building2,
  DollarSign,
  CalendarPlus,
  Briefcase,
  Globe,
  MapPin,
  Link2,
  Users,
} from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useUpdateLead, useDeleteLead, useMoveLead, fetchCurrentUserId } from '@/lib/queries/leads'
import { useStages } from '@/lib/queries/stages'
import {
  leadSchema,
  leadFormToRow,
  caslUpdates,
  EMAIL_SOURCES,
  type LeadFormData,
} from '@/lib/validations/lead'
import { LeadOutreachFields } from './lead-outreach-fields'
import { externalUrl, paymentTermsLabel } from '@/lib/utils'
import { LeadSiteCheck } from './lead-site-check'
import { LeadSignals } from './lead-signals'
import { MeetingFormDialog } from '@/components/meetings/meeting-form-dialog'
import { BookCallDialog } from '@/components/booking/book-call-dialog'
import { useLeadMeetings } from '@/lib/queries/meetings'
import { getRoleLabel } from '@/lib/validations/meeting'
import { useRole } from '@/components/providers/role-provider'
import { displayName, ROLE_LABELS, useAssignLead, useTeamById, wentToManager } from '@/lib/queries/team'
import type { Lead, Meeting } from '@/types/database'

const UNASSIGNED = 'unassigned'

interface LeadSheetProps {
  lead: Lead | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function LeadSheet({ lead, open, onOpenChange }: LeadSheetProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [isMeetingOpen, setIsMeetingOpen] = useState(false)
  const [isBookingOpen, setIsBookingOpen] = useState(false)
  const [editingMeeting, setEditingMeeting] = useState<Meeting | null>(null)
  const updateLead = useUpdateLead()
  const deleteLead = useDeleteLead()
  const moveLead = useMoveLead()
  const { data: stages = [] } = useStages()
  const { data: meetings = [] } = useLeadMeetings(lead?.id)
  const { isManager, userId } = useRole()
  const { byId: team } = useTeamById()
  const teamName = (id: string) => {
    const person = team.get(id)
    return person ? displayName(person) : 'a host'
  }
  const assignLead = useAssignLead()
  // Managers change any lead; others only their own (025_roles.sql)
  const canEdit = isManager || (!!lead && !!userId && lead.assigned_to === userId)
  const owner = lead?.assigned_to ? team.get(lead.assigned_to) : undefined

  const form = useForm<LeadFormData>({
    resolver: zodResolver(leadSchema),
    values: lead
      ? {
          contact_name: lead.contact_name,
          company_name: lead.company_name || '',
          email: lead.email || '',
          phone: lead.phone || '',
          value: lead.value ? Number(lead.value) : null,
          payment_terms: lead.payment_terms ?? null,
          notes: lead.notes || '',
          stage_id: lead.stage_id,
          job_title: lead.job_title || '',
          website: lead.website || '',
          city: lead.city || '',
          region: lead.region || '',
          country: lead.country || '',
          vertical: lead.vertical || '',
          staff_size: lead.staff_size ?? null,
          linkedin_url: lead.linkedin_url || '',
          email_source: lead.email_source ?? null,
          casl_confirmed: !!lead.casl_confirmed_at,
          casl_note: lead.casl_note || '',
        }
      : undefined,
  })

  const currentStage = stages.find((s) => s.id === lead?.stage_id)
  const leadLocation = [lead?.city, lead?.region, lead?.country]
    .filter(Boolean)
    .join(', ')
  const websiteUrl = externalUrl(lead?.website)
  const linkedinUrl = externalUrl(lead?.linkedin_url)
  const emailSourceLabel = EMAIL_SOURCES.find(
    (s) => s.value === lead?.email_source
  )?.label

  const onSubmit = async (data: LeadFormData) => {
    if (!lead) return

    try {
      // Only look up who's ticking when the tick is new
      const userId = data.casl_confirmed && !lead.casl_confirmed_at ? await fetchCurrentUserId() : null
      // The stage goes through move_lead, after the rest: moving into
      // Qualified can hand the lead to a closer, and a plain update that
      // does that is refused (025_roles.sql)
      const { stage_id: stageId, ...fields } = leadFormToRow(data)
      await updateLead.mutateAsync({
        id: lead.id,
        updates: {
          ...fields,
          ...caslUpdates(data.casl_confirmed, lead.casl_confirmed_at, userId),
        },
      })
      const owner =
        stageId && stageId !== lead.stage_id
          ? await moveLead.mutateAsync({ leadId: lead.id, newStageId: stageId, newPosition: null })
          : lead.assigned_to
      setIsEditing(false)
      if (owner !== lead.assigned_to) {
        const to = owner ? team.get(owner) : undefined
        toast.success(
          to && wentToManager(to)
            ? `Lead updated. No closer is in the rotation, so it went to ${displayName(to)} (${ROLE_LABELS[to.role!].toLowerCase()})`
            : to
              ? `Lead updated and handed to ${displayName(to)}`
              : 'Lead updated'
        )
        // It may have left your board
        onOpenChange(false)
      } else {
        toast.success('Lead updated successfully')
      }
    } catch {
      toast.error('Failed to update lead')
    }
  }

  const handleAssign = async (value: string) => {
    if (!lead) return
    try {
      await assignLead.mutateAsync({ leadId: lead.id, userId: value === UNASSIGNED ? null : value })
      const to = value === UNASSIGNED ? undefined : team.get(value)
      toast.success(to ? `Assigned to ${displayName(to)}` : 'Lead unassigned')
      onOpenChange(false)
    } catch {
      toast.error('Failed to assign the lead')
    }
  }

  const handleDelete = async () => {
    if (!lead) return

    try {
      await deleteLead.mutateAsync(lead.id)
      toast.success('Lead deleted successfully')
      onOpenChange(false)
    } catch {
      toast.error('Failed to delete lead')
    }
  }

  if (!lead) return null

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-lg overflow-y-auto">
        <SheetHeader className="space-y-1">
          {/* pr-8 keeps the delete button clear of the sheet's close X */}
          <div className="flex items-center justify-between pr-8">
            <SheetTitle className="text-xl">{lead.contact_name}</SheetTitle>
            {isManager && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="ghost" size="icon" className="text-destructive">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete Lead</AlertDialogTitle>
                    <AlertDialogDescription>
                      Are you sure you want to delete this lead? This action cannot
                      be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={handleDelete}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                      Delete
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
          {currentStage && (
            <Badge
              style={{ backgroundColor: currentStage.color }}
              className="w-fit text-white"
            >
              {currentStage.name}
            </Badge>
          )}
          {isManager ? (
            <div className="flex items-center gap-2 pt-1">
              <span className="text-sm text-muted-foreground">Assigned to</span>
              <Select value={lead.assigned_to ?? UNASSIGNED} onValueChange={handleAssign}>
                <SelectTrigger className="h-8 w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNASSIGNED}>Nobody</SelectItem>
                  {[...team.values()].map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {displayName(person)} · {ROLE_LABELS[person.role!]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <p className="pt-1 text-sm text-muted-foreground">
              Assigned to{' '}
              {lead.assigned_to === userId ? 'you' : owner ? displayName(owner) : 'nobody'}
              {!canEdit && ' · view only'}
            </p>
          )}
        </SheetHeader>

        <div className="mt-6 space-y-6 px-4 pb-6">
          {!isEditing ? (
            <>
              {/* Contact Info */}
              <div className="space-y-3">
                {lead.company_name && (
                  <div className="flex items-center gap-2 text-sm">
                    <Building2 className="h-4 w-4 text-muted-foreground" />
                    <span>{lead.company_name}</span>
                    {lead.vertical && (
                      <Badge variant="secondary">{lead.vertical}</Badge>
                    )}
                  </div>
                )}
                {lead.job_title && (
                  <div className="flex items-center gap-2 text-sm">
                    <Briefcase className="h-4 w-4 text-muted-foreground" />
                    <span>{lead.job_title}</span>
                  </div>
                )}
                {lead.email && (
                  <div className="flex items-center gap-2 text-sm">
                    <Mail className="h-4 w-4 text-muted-foreground" />
                    <a
                      href={`mailto:${lead.email}`}
                      className="text-primary hover:underline"
                    >
                      {lead.email}
                    </a>
                  </div>
                )}
                {lead.phone && (
                  <div className="flex items-center gap-2 text-sm">
                    <Phone className="h-4 w-4 text-muted-foreground" />
                    <a
                      href={`tel:${lead.phone}`}
                      className="text-primary hover:underline"
                    >
                      {lead.phone}
                    </a>
                  </div>
                )}
                {websiteUrl && (
                  <div className="flex items-center gap-2 text-sm">
                    <Globe className="h-4 w-4 text-muted-foreground" />
                    <a
                      href={websiteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      {lead.website}
                    </a>
                  </div>
                )}
                {linkedinUrl && (
                  <div className="flex items-center gap-2 text-sm">
                    <Link2 className="h-4 w-4 text-muted-foreground" />
                    <a
                      href={linkedinUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      LinkedIn profile
                    </a>
                  </div>
                )}
                {leadLocation && (
                  <div className="flex items-center gap-2 text-sm">
                    <MapPin className="h-4 w-4 text-muted-foreground" />
                    <span>{leadLocation}</span>
                  </div>
                )}
                {lead.staff_size && (
                  <div className="flex items-center gap-2 text-sm">
                    <Users className="h-4 w-4 text-muted-foreground" />
                    <span>{lead.staff_size} staff</span>
                  </div>
                )}
                {emailSourceLabel && (
                  <p className="text-xs text-muted-foreground">
                    Email source: {emailSourceLabel}
                  </p>
                )}
                {lead.casl_confirmed_at && (
                  <p className="text-xs text-muted-foreground">
                    CASL basis confirmed {format(new Date(lead.casl_confirmed_at), 'MMM d, yyyy')}
                    {lead.casl_note && `: ${lead.casl_note}`}
                  </p>
                )}
                {lead.value && (
                  <div className="flex items-center gap-2 text-sm font-medium text-green-600">
                    <DollarSign className="h-4 w-4" />
                    <span>
                      ${Number(lead.value).toLocaleString()}
                      {lead.payment_terms && (
                        <span className="text-muted-foreground font-normal ml-1">
                          / {paymentTermsLabel(lead.payment_terms)}
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </div>

              <LeadSignals lead={lead} />

              {isManager && <LeadSiteCheck key={lead.id} lead={lead} />}

              {/* Notes */}
              {lead.notes && (
                <div className="space-y-2">
                  <h4 className="text-sm font-medium">Notes</h4>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                    {lead.notes}
                  </p>
                </div>
              )}

              {/* Meetings */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-medium">
                    Meetings{meetings.length > 0 && ` (${meetings.length})`}
                  </h4>
                  {canEdit && (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setIsBookingOpen(true)}
                        className="h-7 px-2"
                      >
                        <CalendarPlus className="h-3 w-3 mr-1" />
                        Book call
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEditingMeeting(null)
                          setIsMeetingOpen(true)
                        }}
                        className="h-7 px-2"
                      >
                        Log meeting
                      </Button>
                    </div>
                  )}
                </div>
                {meetings.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No meetings logged yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {meetings.map((meeting) => (
                      <button
                        key={meeting.id}
                        type="button"
                        disabled={!canEdit}
                        onClick={() => {
                          setEditingMeeting(meeting)
                          setIsMeetingOpen(true)
                        }}
                        className="w-full rounded-md border p-2 text-left transition-colors hover:bg-muted/50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`truncate text-sm font-medium ${meeting.status === 'cancelled' ? 'line-through text-muted-foreground' : ''}`}
                          >
                            {meeting.title}
                          </span>
                          {meeting.status === 'cancelled' ? (
                            <Badge variant="outline">Cancelled</Badge>
                          ) : meeting.attendee_role ? (
                            <Badge
                              variant={
                                meeting.attendee_role === 'decision_maker'
                                  ? 'default'
                                  : 'secondary'
                              }
                            >
                              {getRoleLabel(meeting.attendee_role)}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {format(new Date(meeting.meeting_date), 'PPp')} ·{' '}
                          {meeting.attendee_name}
                          {meeting.host_id && ` · with ${teamName(meeting.host_id)}`}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Timestamps */}
              <div className="space-y-1 text-xs text-muted-foreground border-t pt-4">
                <p>Created: {format(new Date(lead.created_at), 'PPp')}</p>
                <p>Updated: {format(new Date(lead.updated_at), 'PPp')}</p>
              </div>

              {canEdit && (
                <Button onClick={() => setIsEditing(true)} className="w-full">
                  Edit Lead
                </Button>
              )}
            </>
          ) : (
            <Form {...form}>
              <form
                onSubmit={form.handleSubmit(onSubmit)}
                className="space-y-4"
              >
                <FormField
                  control={form.control}
                  name="contact_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Contact Name *</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="company_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Company</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email</FormLabel>
                      <FormControl>
                        <Input type="email" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="phone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Phone</FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="value"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Deal Value</FormLabel>
                        <FormControl>
                          <Input
                            type="number"
                            value={field.value ?? ''}
                            onChange={(e) => {
                              const val = e.target.value
                              field.onChange(val === '' ? null : Number(val))
                            }}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="payment_terms"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Payment Terms</FormLabel>
                        <Select
                          value={field.value ?? ''}
                          onValueChange={(val) => field.onChange(val || null)}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select terms" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="one_time">One Time</SelectItem>
                            <SelectItem value="monthly">Monthly</SelectItem>
                            <SelectItem value="hourly">Hourly</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name="notes"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Notes</FormLabel>
                      <FormControl>
                        <Textarea
                          className="resize-none"
                          rows={3}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <LeadOutreachFields control={form.control} />

                <div className="flex gap-2 pt-4">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsEditing(false)}
                    className="flex-1"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={updateLead.isPending}
                    className="flex-1"
                  >
                    {updateLead.isPending ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </form>
            </Form>
          )}
        </div>

        <MeetingFormDialog
          open={isMeetingOpen}
          onOpenChange={setIsMeetingOpen}
          lead={lead}
          meeting={editingMeeting}
        />
        {lead && (
          <BookCallDialog open={isBookingOpen} onOpenChange={setIsBookingOpen} lead={lead} />
        )}
      </SheetContent>
    </Sheet>
  )
}
