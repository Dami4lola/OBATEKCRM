'use client'

import { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { displayName, ROLE_LABELS, useTeamById } from '@/lib/queries/team'

// Who gets a batch of new leads: the usual rotation, or people picked by
// hand who take turns (026_assign_fallback_and_pick.sql). An empty list
// means the rotation.

export interface Assignment {
  mode: 'rotation' | 'pick'
  people: string[]
}

export const ROTATION: Assignment = { mode: 'rotation', people: [] }

// What to send: undefined for the rotation
export function assignToOf(assignment: Assignment): string[] | undefined {
  return assignment.mode === 'pick' ? assignment.people : undefined
}

// "Pick people" with nobody ticked can't go ahead
export function assignmentReady(assignment: Assignment): boolean {
  return assignment.mode === 'rotation' || assignment.people.length > 0
}

interface AssignToPickerProps {
  value: Assignment
  onChange: (value: Assignment) => void
  disabled?: boolean
}

export function AssignToPicker({ value, onChange, disabled }: AssignToPickerProps) {
  const { byId } = useTeamById()
  const people = [...byId.values()]
  const idPrefix = useId()

  const toggle = (id: string, checked: boolean) =>
    onChange({
      mode: 'pick',
      people: checked ? [...value.people, id] : value.people.filter((p) => p !== id),
    })

  return (
    <div className="space-y-2">
      <Label>Assign to</Label>
      <Select
        value={value.mode}
        onValueChange={(mode) => onChange({ mode: mode as Assignment['mode'], people: value.people })}
        disabled={disabled}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="rotation">Share out in turn (usual rotation)</SelectItem>
          <SelectItem value="pick">Pick people</SelectItem>
        </SelectContent>
      </Select>

      {value.mode === 'pick' && (
        <div className="space-y-2 rounded-md border p-3">
          {people.length === 0 && <p className="text-sm text-muted-foreground">No one on the team yet.</p>}
          {people.map((person) => (
            <div key={person.id} className="flex items-center gap-2">
              <Checkbox
                id={`${idPrefix}-${person.id}`}
                checked={value.people.includes(person.id)}
                disabled={disabled}
                onCheckedChange={(checked) => toggle(person.id, checked === true)}
              />
              <Label htmlFor={`${idPrefix}-${person.id}`} className="font-normal">
                {displayName(person)} · {ROLE_LABELS[person.role!]}
                {!person.active && <span className="text-muted-foreground"> (not in rotation)</span>}
              </Label>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            {value.people.length === 0
              ? 'Tick who gets these leads.'
              : value.people.length === 1
                ? 'They get every lead.'
                : `Split evenly between these ${value.people.length} people.`}
          </p>
        </div>
      )}
    </div>
  )
}
