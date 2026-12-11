import { ManagersOnly } from '@/components/layout/managers-only'
import { ResultsDashboard } from '@/components/results/results-dashboard'

export default function ResultsPage() {
  return (
    <ManagersOnly>
      <ResultsDashboard />
    </ManagersOnly>
  )
}
