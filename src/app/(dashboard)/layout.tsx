export const dynamic = 'force-dynamic'

import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { QueryProvider } from '@/components/providers/query-provider'
import { Toaster } from 'sonner'
import { NoAccess } from '@/components/layout/no-access'
import { RoleProvider } from '@/components/providers/role-provider'
import { createClient } from '@/lib/supabase/server'
import type { TeamRole } from '@/types/database'

// Database policies are what actually protect the data; this tells a
// signed-in non-member why everything is empty, and the UI what to offer
async function getTeamAccess(): Promise<{
  allowed: boolean
  email: string | null
  userId: string | null
  role: TeamRole
}> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { allowed: true, email: null, userId: null, role: 'manager' }

  const email = user.email ?? null
  const { data: isMember, error } = await supabase.rpc('is_team_member')
  // Fail closed: if the check itself errors, don't show the app
  if (error) {
    console.error('is_team_member check failed:', error.message)
    return { allowed: false, email, userId: user.id, role: 'setter' }
  }
  if (isMember !== true) return { allowed: false, email, userId: user.id, role: 'setter' }

  // Before 025_roles.sql everyone on the team can do everything
  const { data: role, error: roleError } = await supabase.rpc('my_role')
  return { allowed: true, email, userId: user.id, role: roleError || !role ? 'manager' : role }
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const access = await getTeamAccess()
  if (!access.allowed) return <NoAccess email={access.email} />

  return (
    <QueryProvider>
      <RoleProvider role={access.role} userId={access.userId}>
        <div className="flex h-screen overflow-hidden">
          <Sidebar />
          <div className="flex flex-1 flex-col overflow-hidden">
            <Header />
            <main className="flex-1 overflow-auto bg-gray-50 dark:bg-gray-900 p-6">
              {children}
            </main>
          </div>
        </div>
        <Toaster position="top-right" />
      </RoleProvider>
    </QueryProvider>
  )
}
