'use client'

import { Lock } from 'lucide-react'
import { useRole } from '@/components/providers/role-provider'

// Pages for managers (025_roles.sql). The database already refuses their
// data to anyone else; this says so instead of showing an empty page.
export function ManagersOnly({ children }: { children: React.ReactNode }) {
  const { isManager } = useRole()
  if (isManager) return <>{children}</>
  return (
    <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
      <Lock className="h-6 w-6" />
      <p>Only managers can see this page.</p>
    </div>
  )
}
