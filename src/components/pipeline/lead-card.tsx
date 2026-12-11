'use client'

import { Draggable } from '@hello-pangea/dnd'
import { DollarSign, Building2, User } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { ScoreBadge } from '@/components/outreach/score-badge'
import { scoreLead } from '@/lib/outreach/scoring'
import { paymentTermsLabel } from '@/lib/utils'
import type { OutreachSettings } from '@/lib/outreach/settings'
import { displayName, initials, ROLE_LABELS, type Person } from '@/lib/queries/team'
import type { Lead } from '@/types/database'

interface LeadCardProps {
  lead: Lead
  index: number
  onClick?: () => void
  // Passed down from the board so every card shares one settings query
  settings?: OutreachSettings
  // A lead you can only view (025_roles.sql)
  dragDisabled?: boolean
  // Who has it, when the board shows more than your own leads
  owner?: Person
}

export function LeadCard({ lead, index, onClick, settings, dragDisabled, owner }: LeadCardProps) {
  const score = settings
    ? scoreLead(lead, settings)
    : null

  return (
    <Draggable draggableId={lead.id} index={index} isDragDisabled={dragDisabled}>
      {(provided, snapshot) => (
        <div
          ref={provided.innerRef}
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          onClick={onClick}
        >
          <Card
            className={`cursor-pointer transition-shadow hover:shadow-md ${
              snapshot.isDragging ? 'shadow-lg ring-2 ring-primary/20' : ''
            }`}
          >
            <CardContent className="p-3 space-y-2">
              <div className="flex items-start justify-between">
                <div className="font-medium text-sm truncate flex-1">
                  {lead.contact_name}
                </div>
                {owner && (
                  <span
                    className="ml-2 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 px-1 text-[10px] font-semibold text-primary"
                    title={`${displayName(owner)} (${ROLE_LABELS[owner.role!]})`}
                  >
                    {initials(owner)}
                  </span>
                )}
                {score && settings && (
                  <ScoreBadge score={score} threshold={settings.score_threshold} />
                )}
              </div>

              {lead.company_name && lead.company_name !== lead.contact_name && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Building2 className="h-3 w-3" />
                  <span className="truncate">{lead.company_name}</span>
                </div>
              )}

              {lead.email && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <User className="h-3 w-3" />
                  <span className="truncate">{lead.email}</span>
                </div>
              )}

              {lead.value && (
                <div className="flex items-center gap-1 text-xs font-medium text-green-600 dark:text-green-500">
                  <DollarSign className="h-3 w-3" />
                  <span>{Number(lead.value).toLocaleString()}</span>
                  {lead.payment_terms && (
                    <span className="truncate">/ {paymentTermsLabel(lead.payment_terms)}</span>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </Draggable>
  )
}
