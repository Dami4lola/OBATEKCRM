'use client'

import { FindLeadsDialog } from '@/components/outreach/find-leads-dialog'
import { CheckSitesDialog } from '@/components/outreach/check-sites-dialog'
import { CleanupLeadsDialog } from '@/components/outreach/cleanup-leads-dialog'
import { TodaysCallsDialog } from '@/components/outreach/todays-calls-dialog'
import { BuyingSignalsDialog } from '@/components/outreach/buying-signals-dialog'
import { RunOutreachButton } from '@/components/outreach/run-outreach-button'
import { useRole } from '@/components/providers/role-provider'

// The outreach tools are for managers (025_roles.sql); everyone gets
// today's calls, limited by the database to their own leads
export function PipelineActions() {
  const { isManager } = useRole()
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {isManager && (
        <>
          <FindLeadsDialog />
          <CheckSitesDialog />
          <CleanupLeadsDialog />
          <BuyingSignalsDialog />
        </>
      )}
      <TodaysCallsDialog />
      {isManager && <RunOutreachButton />}
    </div>
  )
}
