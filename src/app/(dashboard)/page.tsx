import { PipelineBoard } from '@/components/pipeline/pipeline-board'
import { PipelineActions } from '@/components/pipeline/pipeline-actions'
import { RunOutreachProvider } from '@/components/outreach/run-outreach-provider'

export default function DashboardPage() {
  return (
    <RunOutreachProvider>
      <div className="h-full">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">Sales Pipeline</h1>
            <p className="text-muted-foreground">
              Drag and drop leads to move them through your pipeline
            </p>
          </div>
          <PipelineActions />
        </div>
        <PipelineBoard />
      </div>
    </RunOutreachProvider>
  )
}
