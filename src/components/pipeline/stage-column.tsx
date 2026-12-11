'use client'

import { Droppable } from '@hello-pangea/dnd'
import { Plus, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LeadCard } from './lead-card'
import type { OutreachSettings } from '@/lib/outreach/settings'
import type { Person } from '@/lib/queries/team'
import type { Stage, Lead } from '@/types/database'

interface StageColumnProps {
  stage: Stage
  leads: Lead[]
  // Managers only (025_roles.sql)
  onAddLead?: (stageId: string) => void
  onLeadClick: (lead: Lead) => void
  // Set on the stage outreach gathers from
  onRunOutreach?: () => void
  outreachSettings?: OutreachSettings
  // Leads you can only view (a setter's, seen by a closer) don't move
  canDrag?: (lead: Lead) => boolean
  // Shown on the card when the board shows more than your own leads
  ownerOf?: (lead: Lead) => Person | undefined
}

export function StageColumn({
  stage,
  leads,
  onAddLead,
  onLeadClick,
  onRunOutreach,
  outreachSettings,
  canDrag,
  ownerOf,
}: StageColumnProps) {
  const totalValue = leads.reduce(
    (sum, lead) => sum + (Number(lead.value) || 0),
    0
  )

  return (
    <div className="flex flex-col h-full w-72 flex-shrink-0">
      {/* Column Header */}
      <div className="flex items-center justify-between mb-3 px-1">
        <div className="flex items-center gap-2">
          <div
            className="w-3 h-3 rounded-full"
            style={{ backgroundColor: stage.color || '#6366f1' }}
          />
          <h3 className="font-semibold text-sm">{stage.name}</h3>
          <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
            {leads.length}
          </span>
        </div>
        <div className="flex items-center">
          {onRunOutreach && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={onRunOutreach}
              title="Run outreach on these leads"
            >
              <Send className="h-4 w-4" />
            </Button>
          )}
          {onAddLead && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => onAddLead(stage.id)}
            >
              <Plus className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* Value summary */}
      {totalValue > 0 && (
        <div className="text-xs text-muted-foreground mb-2 px-1">
          ${totalValue.toLocaleString()}
        </div>
      )}

      {/* Droppable area */}
      <Droppable droppableId={stage.id}>
        {(provided, snapshot) => (
          <div
            ref={provided.innerRef}
            {...provided.droppableProps}
            className={`flex-1 rounded-lg p-2 space-y-2 overflow-y-auto transition-colors ${
              snapshot.isDraggingOver
                ? 'bg-primary/5 ring-2 ring-primary/20'
                : 'bg-gray-50 dark:bg-gray-900/50'
            }`}
          >
            {leads.map((lead, index) => (
              <LeadCard
                key={lead.id}
                lead={lead}
                index={index}
                onClick={() => onLeadClick(lead)}
                settings={outreachSettings}
                dragDisabled={canDrag ? !canDrag(lead) : false}
                owner={ownerOf?.(lead)}
              />
            ))}
            {provided.placeholder}

            {leads.length === 0 && !snapshot.isDraggingOver && (
              <div className="text-center py-8 text-xs text-muted-foreground">
                No leads yet
              </div>
            )}
          </div>
        )}
      </Droppable>
    </div>
  )
}
