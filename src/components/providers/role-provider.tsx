'use client'

import { createContext, useContext, useMemo } from 'react'
import type { TeamRole } from '@/types/database'

// Who's signed in and what they may do (025_roles.sql). The database
// policies are what protect the data; this only decides what the UI offers.
export interface RoleInfo {
  role: TeamRole
  userId: string | null
  isManager: boolean
  isCloser: boolean
  isSetter: boolean
}

export function roleInfo(role: TeamRole, userId: string | null): RoleInfo {
  return {
    role,
    userId,
    isManager: role === 'owner' || role === 'manager',
    isCloser: role === 'closer',
    isSetter: role === 'setter',
  }
}

// Without a provider (the browser demo) everything shows, as before roles
const RoleContext = createContext<RoleInfo>(roleInfo('manager', null))

export function RoleProvider({
  role,
  userId,
  children,
}: {
  role: TeamRole
  userId: string | null
  children: React.ReactNode
}) {
  const value = useMemo(() => roleInfo(role, userId), [role, userId])
  return <RoleContext.Provider value={value}>{children}</RoleContext.Provider>
}

export function useRole(): RoleInfo {
  return useContext(RoleContext)
}
