import { describe, expect, it } from 'vitest'
import { dropPosition, type Positioned } from '../src/lib/pipeline/drop-position'

// The board shows only some leads in a column (025_roles.sql). These run a
// drop through dropPosition, then through a copy of move_lead's SQL on the
// whole column, and check the leads you can see end up where you dropped.

interface Row extends Positioned {
  stage: string
  visible: boolean
}

// supabase/migrations/025_roles.sql, move_lead
function moveLead(rows: Row[], id: string, newStage: string, newPosition: number) {
  const lead = rows.find((r) => r.id === id)!
  const oldStage = lead.stage
  const oldPosition = lead.position_index
  for (const r of rows) {
    if (r === lead) continue
    if (oldStage === newStage) {
      if (r.stage !== newStage) continue
      if (newPosition > oldPosition) {
        if (r.position_index > oldPosition && r.position_index <= newPosition) r.position_index--
      } else if (r.position_index >= newPosition && r.position_index < oldPosition) {
        r.position_index++
      }
    } else {
      if (r.stage === oldStage && r.position_index > oldPosition) r.position_index--
      if (r.stage === newStage && r.position_index >= newPosition) r.position_index++
    }
  }
  lead.stage = newStage
  lead.position_index = newPosition
}

// A column of leads, in order; lowercase ids are hidden from you
function column(stage: string, ids: string): Row[] {
  return [...ids].map((id, index) => ({ id, stage, position_index: index, visible: id === id.toUpperCase() }))
}

function shown(rows: Row[], stage: string): Row[] {
  return rows
    .filter((r) => r.stage === stage && r.visible)
    .sort((a, b) => a.position_index - b.position_index)
}

function ids(rows: Row[]): string {
  return rows.map((r) => r.id).join('')
}

// Drag the lead shown at `from` in one column to `to` in another (or the same)
function drag(rows: Row[], fromStage: string, from: number, toStage: string, to: number) {
  const source = shown(rows, fromStage)
  const destination = shown(rows, toStage)
  const position = dropPosition({
    source,
    destination,
    sameStage: fromStage === toStage,
    sourceIndex: from,
    destinationIndex: to,
  })
  moveLead(rows, source[from].id, toStage, position)
}

describe('dropping a lead in the same column', () => {
  it('moves down past leads you can see, with hidden ones between', () => {
    const rows = column('new', 'AxBCyD')
    drag(rows, 'new', 0, 'new', 2)
    expect(ids(shown(rows, 'new'))).toBe('BCAD')
  })

  it('moves up', () => {
    const rows = column('new', 'AxByCzD')
    drag(rows, 'new', 3, 'new', 1)
    expect(ids(shown(rows, 'new'))).toBe('ADBC')
  })

  it('moves to the bottom', () => {
    const rows = column('new', 'ABxCy')
    drag(rows, 'new', 0, 'new', 2)
    expect(ids(shown(rows, 'new'))).toBe('BCA')
  })

  it('moves to the top', () => {
    const rows = column('new', 'xAByC')
    drag(rows, 'new', 2, 'new', 0)
    expect(ids(shown(rows, 'new'))).toBe('CAB')
  })
})

describe('dropping a lead in another column', () => {
  it('lands in front of the lead it was dropped on', () => {
    const rows = [...column('new', 'AxB'), ...column('qualified', 'CyDzE')]
    drag(rows, 'new', 0, 'qualified', 1)
    expect(ids(shown(rows, 'qualified'))).toBe('CADE')
    expect(ids(shown(rows, 'new'))).toBe('B')
  })

  it('lands at the end', () => {
    const rows = [...column('new', 'A'), ...column('qualified', 'CxD')]
    drag(rows, 'new', 0, 'qualified', 2)
    expect(ids(shown(rows, 'qualified'))).toBe('CDA')
  })

  it('lands in a column where you can see nothing', () => {
    const rows = [...column('new', 'A'), ...column('qualified', 'xy')]
    drag(rows, 'new', 0, 'qualified', 0)
    expect(ids(shown(rows, 'qualified'))).toBe('A')
  })

  it('keeps hidden leads in order and positions unique', () => {
    const rows = [...column('new', 'AxBy'), ...column('qualified', 'zCwD')]
    drag(rows, 'new', 1, 'qualified', 1)
    const qualified = rows.filter((r) => r.stage === 'qualified').sort((a, b) => a.position_index - b.position_index)
    // Straight in front of D, the lead it was dropped on
    expect(ids(qualified)).toBe('zCwBD')
    expect(new Set(qualified.map((r) => r.position_index)).size).toBe(qualified.length)
  })
})
