// The board shows only some of a column's leads (your own, or one
// person's), but position_index counts every lead in the stage. So a drop
// is turned into the position of the lead it landed next to, which
// move_lead (025_roles.sql) understands, instead of the on-screen index.

export interface Positioned {
  id: string
  position_index: number
}

export interface Drop {
  // The columns as shown, in order, before the drag
  source: Positioned[]
  destination: Positioned[]
  sameStage: boolean
  sourceIndex: number
  destinationIndex: number
}

export function dropPosition({ source, destination, sameStage, sourceIndex, destinationIndex }: Drop): number {
  if (sameStage) {
    const rest = source.filter((_, i) => i !== sourceIndex)
    // move_lead shifts the leads in between, so the dragged lead takes the
    // place of the one it lands after (moving down) or before (moving up)
    if (destinationIndex > sourceIndex) return rest[destinationIndex - 1].position_index
    return rest[destinationIndex].position_index
  }

  // Another column: in front of the lead it landed on, or after the last
  if (destinationIndex < destination.length) return destination[destinationIndex].position_index
  const last = destination[destination.length - 1]
  return last ? last.position_index + 1 : 0
}
