'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Shuffle, UserMinus, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useRole } from '@/components/providers/role-provider'
import {
  displayName,
  ROLE_LABELS,
  usePeople,
  useRemoveTeamMember,
  useSetMemberActive,
  useSetTeamMember,
  useShareOutUnassigned,
  type AssignableRole,
  type Person,
} from '@/lib/queries/team'

const ASSIGNABLE: AssignableRole[] = ['setter', 'closer', 'manager']

const ROLE_HELP: Record<AssignableRole, string> = {
  setter: 'Works their own leads in New and Contacted',
  closer: 'Gets qualified leads in turn; can view setters’ pipelines',
  manager: 'Sees everyone’s pipeline and runs outreach',
}

// The database's message when it refused, else a fallback
function failure(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown })?.message
  return typeof message === 'string' && message ? message : fallback
}

// Roles and the round-robin (025_roles.sql). Managers only: the page is
// gated, and the database functions check again.
export function TeamCard() {
  const { userId } = useRole()
  const { data: people = [], isLoading } = usePeople()
  const setMember = useSetTeamMember()
  const setActive = useSetMemberActive()
  const remove = useRemoveTeamMember()
  const shareOut = useShareOutUnassigned()
  const [removing, setRemoving] = useState<Person | null>(null)

  const members = people.filter((p) => p.role)
  const others = people.filter((p) => !p.role)

  const changeRole = async (person: Person, role: AssignableRole) => {
    try {
      await setMember.mutateAsync({ userId: person.id, role })
      toast.success(`${displayName(person)} is now a ${ROLE_LABELS[role].toLowerCase()}`)
    } catch (error) {
      toast.error(failure(error, 'Failed to change the role'))
    }
  }

  const toggleActive = async (person: Person, active: boolean) => {
    try {
      await setActive.mutateAsync({ userId: person.id, active })
    } catch (error) {
      toast.error(failure(error, 'Failed to change the rotation'))
    }
  }

  const onRemove = async () => {
    if (!removing) return
    try {
      await remove.mutateAsync(removing.id)
      toast.success(`${displayName(removing)} removed; their leads are unassigned`)
    } catch (error) {
      toast.error(failure(error, 'Failed to remove them'))
    } finally {
      setRemoving(null)
    }
  }

  const onShareOut = async () => {
    try {
      const count = await shareOut.mutateAsync()
      toast.success(
        count ? `Shared out ${count} lead${count === 1 ? '' : 's'}` : 'No unassigned leads to share out'
      )
    } catch (error) {
      toast.error(failure(error, 'Failed to share out leads'))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="h-5 w-5" />
          Team
        </CardTitle>
        <CardDescription>
          New leads go to setters in turn. A lead moved into Qualified goes to the next closer. Untick
          &quot;In rotation&quot; to stop someone getting new leads without taking their current ones away.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="divide-y rounded-md border">
            {members.map((person) => {
              const locked = person.role === 'owner' || person.id === userId
              const inRotation = person.role === 'setter' || person.role === 'closer'
              return (
                <div key={person.id} className="flex flex-wrap items-center gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {displayName(person)}
                      {person.id === userId && <span className="text-muted-foreground"> (you)</span>}
                    </p>
                    {person.name && <p className="truncate text-xs text-muted-foreground">{person.email}</p>}
                  </div>

                  {inRotation && (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={person.active}
                        onCheckedChange={(checked) => toggleActive(person, checked === true)}
                      />
                      In rotation
                    </label>
                  )}

                  {locked ? (
                    <Badge variant="secondary">{ROLE_LABELS[person.role!]}</Badge>
                  ) : (
                    <Select
                      value={person.role!}
                      onValueChange={(role) => changeRole(person, role as AssignableRole)}
                    >
                      <SelectTrigger className="h-8 w-32">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ASSIGNABLE.map((role) => (
                          <SelectItem key={role} value={role}>
                            <span title={ROLE_HELP[role]}>{ROLE_LABELS[role]}</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}

                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-destructive"
                    disabled={locked}
                    onClick={() => setRemoving(person)}
                    title={locked ? undefined : 'Remove from the team'}
                  >
                    <UserMinus className="h-4 w-4" />
                  </Button>
                </div>
              )
            })}
          </div>
        )}

        {others.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-sm font-medium">Signed up, not on the team</h4>
            <p className="text-xs text-muted-foreground">They can sign in but see nothing until you add them.</p>
            <div className="divide-y rounded-md border">
              {others.map((person) => (
                <div key={person.id} className="flex items-center gap-3 p-3">
                  <p className="min-w-0 flex-1 truncate text-sm">{displayName(person)}</p>
                  <Select onValueChange={(role) => changeRole(person, role as AssignableRole)}>
                    <SelectTrigger className="h-8 w-32">
                      <SelectValue placeholder="Add as…" />
                    </SelectTrigger>
                    <SelectContent>
                      {ASSIGNABLE.map((role) => (
                        <SelectItem key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <p className="text-sm text-muted-foreground">
            Give every unassigned lead to the next setter (New, Contacted) or closer (Qualified on).
          </p>
          <Button variant="outline" onClick={onShareOut} disabled={shareOut.isPending}>
            <Shuffle className="mr-2 h-4 w-4" />
            Share out unassigned leads
          </Button>
        </div>
      </CardContent>

      <AlertDialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing ? displayName(removing) : ''}?</AlertDialogTitle>
            <AlertDialogDescription>
              They&apos;ll still be able to sign in, but will see nothing. Their leads become unassigned:
              only managers see them until you share them out again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={onRemove}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
