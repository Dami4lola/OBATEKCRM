'use client'

import { useState, useMemo } from 'react'
import { DragDropContext, type DropResult } from '@hello-pangea/dnd'
import { toast } from 'sonner'
import { useStages } from '@/lib/queries/stages'
import { useLeads, useMoveLead } from '@/lib/queries/leads'
import { displayName, ROLE_LABELS, useTeamById, wentToManager, type Person } from '@/lib/queries/team'
import { dropPosition } from '@/lib/pipeline/drop-position'
import { StageColumn } from './stage-column'
import { LeadFormDialog } from '@/components/leads/lead-form-dialog'
import { LeadSheet } from '@/components/leads/lead-sheet'
import { useRunOutreach } from '@/components/outreach/run-outreach-provider'
import { useRole } from '@/components/providers/role-provider'
import { useOutreachSettings } from '@/lib/queries/outreach'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { Lead } from '@/types/database'

const DEFAULT_PIPELINE_ID = '00000000-0000-0000-0000-000000000001'

// Whose leads the board shows. The database already limits it to what
// you may see (025_roles.sql); this narrows it further.
type View = 'all' | 'mine' | 'unassigned' | string

function inView(lead: Lead, view: View, userId: string | null): boolean {
  if (view === 'all') return true
  if (view === 'mine') return lead.assigned_to === userId
  if (view === 'unassigned') return lead.assigned_to === null
  return lead.assigned_to === view
}

export function PipelineBoard() {
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null)
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null)
  const [isAddLeadOpen, setIsAddLeadOpen] = useState(false)
  const [isLeadSheetOpen, setIsLeadSheetOpen] = useState(false)

  const { isManager, isCloser, userId } = useRole()
  // Managers start on everyone; closers on their own (they can look at setters')
  const [view, setView] = useState<View>(isManager ? 'all' : 'mine')

  const { data: stages = [], isLoading: stagesLoading } = useStages(DEFAULT_PIPELINE_ID)
  const { data: leads = [], isLoading: leadsLoading } = useLeads()
  const { byId: team } = useTeamById()
  const moveLead = useMoveLead()
  const { openRunOutreach } = useRunOutreach()
  const { data: outreachSettings } = useOutreachSettings()
  const outreachStageName = outreachSettings?.source_stage_name.toLowerCase()

  // Who the picker offers: managers everyone on the team, closers the setters
  const viewable = useMemo(() => {
    const people = [...team.values()].filter((p) => p.id !== userId)
    if (isManager) return people
    if (isCloser) return people.filter((p) => p.role === 'setter')
    return []
  }, [team, userId, isManager, isCloser])

  const canEdit = (lead: Lead) => isManager || (!!userId && lead.assigned_to === userId)
  // Initials on cards only when the board shows more than your own leads
  const ownerOf = (lead: Lead): Person | undefined =>
    view !== 'mine' && lead.assigned_to ? team.get(lead.assigned_to) : undefined

  // Group leads by stage
  const leadsByStage = useMemo(() => {
    const grouped: Record<string, Lead[]> = {}
    // Setters only ever get their own leads from the database
    const shown = isManager || isCloser ? leads.filter((lead) => inView(lead, view, userId)) : leads
    stages.forEach((stage) => {
      grouped[stage.id] = shown
        .filter((lead) => lead.stage_id === stage.id)
        .sort((a, b) => a.position_index - b.position_index)
    })
    return grouped
  }, [stages, leads, view, userId, isManager, isCloser])

  const handleDragEnd = async (result: DropResult) => {
    const { destination, source, draggableId } = result

    // Dropped outside any droppable
    if (!destination) return

    // Dropped in the same position
    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return
    }

    const lead = leads.find((l) => l.id === draggableId)
    if (!lead) return

    try {
      const owner = await moveLead.mutateAsync({
        leadId: draggableId,
        newStageId: destination.droppableId,
        newPosition: dropPosition({
          source: leadsByStage[source.droppableId] ?? [],
          destination: leadsByStage[destination.droppableId] ?? [],
          sameStage: destination.droppableId === source.droppableId,
          sourceIndex: source.index,
          destinationIndex: destination.index,
        }),
      })
      if (owner !== (lead.assigned_to ?? null)) {
        const stage = stages.find((s) => s.id === destination.droppableId)
        const to = owner ? team.get(owner) : undefined
        if (to && wentToManager(to)) {
          toast.info(`No closer is in the rotation, so it went to ${displayName(to)} (${ROLE_LABELS[to.role!].toLowerCase()})`)
        } else if (to) {
          toast.success(`Handed to ${displayName(to)} (${ROLE_LABELS[to.role!].toLowerCase()})`)
        } else if (!owner && stage?.owner_role) {
          toast.info(`No ${stage.owner_role} is in the rotation, so a manager will assign it`)
        }
      }
    } catch {
      toast.error('Failed to move lead')
    }
  }

  const handleAddLead = (stageId: string) => {
    setSelectedStageId(stageId)
    setIsAddLeadOpen(true)
  }

  const handleLeadClick = (lead: Lead) => {
    setSelectedLead(lead)
    setIsLeadSheetOpen(true)
  }

  if (stagesLoading || leadsLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-muted-foreground">Loading pipeline...</div>
      </div>
    )
  }

  return (
    <>
      {/* Only when there's someone else to look at */}
      {viewable.length > 0 && (
        <div className="mb-4 flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Viewing</span>
          <Select value={view} onValueChange={setView}>
            <SelectTrigger className="h-8 w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {isManager && <SelectItem value="all">Everyone</SelectItem>}
              <SelectItem value="mine">My leads</SelectItem>
              {isCloser && <SelectItem value="all">Mine and all setters</SelectItem>}
              {isManager && <SelectItem value="unassigned">Unassigned</SelectItem>}
              {viewable.map((person) => (
                <SelectItem key={person.id} value={person.id}>
                  {displayName(person)} · {ROLE_LABELS[person.role!]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <DragDropContext onDragEnd={handleDragEnd}>
        <div className="flex gap-4 h-[calc(100vh-12rem)] overflow-x-auto pb-4">
          {stages.map((stage) => (
            <StageColumn
              key={stage.id}
              stage={stage}
              leads={leadsByStage[stage.id] || []}
              onAddLead={isManager ? handleAddLead : undefined}
              onLeadClick={handleLeadClick}
              onRunOutreach={
                isManager && stage.name.toLowerCase() === outreachStageName
                  ? openRunOutreach
                  : undefined
              }
              outreachSettings={outreachSettings}
              canDrag={canEdit}
              ownerOf={ownerOf}
            />
          ))}
        </div>
      </DragDropContext>

      <LeadFormDialog
        open={isAddLeadOpen}
        onOpenChange={setIsAddLeadOpen}
        stageId={selectedStageId}
      />

      <LeadSheet
        lead={selectedLead}
        open={isLeadSheetOpen}
        onOpenChange={setIsLeadSheetOpen}
      />
    </>
  )
}
