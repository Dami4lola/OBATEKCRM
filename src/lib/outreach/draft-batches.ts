import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { clearEmailBatch, fetchBatchedEmails, fetchUndraftedEmailIds, markEmailsBatched } from './adapters/obatek-crm'
import { anthropic, draftProblems, draftRequestParams, draftWithClaude, parseDraftMessage, type DraftAttempt } from './copywriter'
import { errorMessage } from './errors'
import { buildDraftJob, finishDraft, PrepareError, type DraftJob, type PrepareOptions } from './prepare-email'

// The scheduler's drafts through the Message Batches API: half the price of
// a live call, back when the batch ends (most within an hour, at most 24h).
// One tick sends the drafts off; a later tick collects them. Drafts made in
// the pop-up stay live (prepareEmail). Turned on by cron_draft_batch
// (029_draft_batches.sql). OUTREACH_PLAN.md §8.

type Crm = SupabaseClient<Database>
type Keys = Pick<PrepareOptions, 'placesKey' | 'pagespeedKey'>

// A batch that hasn't ended by now never will (they expire at 24h)
const BATCH_GIVE_UP_MS = 26 * 3_600_000

// Gone, already reviewed, or blocked (no mail server): nothing to draft
const SKIP_STATUSES = [404, 409, 422]

export type DraftMessage = Parameters<typeof parseDraftMessage>[0]

export type BatchResult = {
  custom_id: string
  result: { type: 'succeeded'; message: DraftMessage } | { type: 'errored' | 'canceled' | 'expired' }
}

// The few calls used, so tests can stand in for Anthropic
export interface DraftBatchApi {
  create(requests: { custom_id: string; params: ReturnType<typeof draftRequestParams> }[]): Promise<{ id: string }>
  retrieve(id: string): Promise<{ processing_status: string; created_at: string }>
  results(id: string): Promise<AsyncIterable<BatchResult>>
}

export function liveBatchApi(): DraftBatchApi {
  const batches = anthropic().beta.messages.batches
  return {
    create: (requests) => batches.create({ requests }),
    retrieve: (id) => batches.retrieve(id),
    results: async (id) => (await batches.results(id)) as AsyncIterable<BatchResult>,
  }
}

function isSkip(error: unknown): boolean {
  return error instanceof PrepareError && SKIP_STATUSES.includes(error.status)
}

function startOfToday(now: Date): Date {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  return start
}

export interface SubmitResult {
  batchId: string | null
  submitted: number
  skipped: number
  stopped: string | null
  // The batch was refused: these were drafted live instead, at full price
  batchError: string | null
  draftedLive: number
}

// Sends this tick's undrafted emails off as one batch
export async function submitDraftBatch(
  crm: Crm,
  limit: number,
  keys: Keys,
  api: DraftBatchApi = liveBatchApi(),
  now = new Date()
): Promise<SubmitResult> {
  const result: SubmitResult = { batchId: null, submitted: 0, skipped: 0, stopped: null, batchError: null, draftedLive: 0 }
  const ids = await fetchUndraftedEmailIds(crm, limit, { notInBatch: true })
  if (ids.length === 0) return result

  // Drafts already sent off today count towards the daily cap
  const since = startOfToday(now).getTime()
  const pendingToday = (await fetchBatchedEmails(crm)).filter((e) => new Date(e.draft_batch_at).getTime() >= since).length

  const jobs: DraftJob[] = []
  for (const id of ids) {
    try {
      jobs.push(await buildDraftJob(crm, id, keys, { pendingToday: pendingToday + jobs.length }))
    } catch (error) {
      if (isSkip(error)) {
        result.skipped++
        continue
      }
      // The cap, or something every draft would hit: try again next tick
      result.stopped = errorMessage(error)
      break
    }
  }
  if (jobs.length === 0) return result

  let batch: { id: string }
  try {
    batch = await api.create(
      jobs.map((job) => ({ custom_id: job.email.id, params: draftRequestParams(job.input, []) }))
    )
  } catch (error) {
    // Never let a batch problem stop drafting: write them live, as before
    result.batchError = errorMessage(error)
    for (const job of jobs) {
      await finishDraft(crm, job, await draftWithClaude(job.input))
      result.draftedLive++
    }
    return result
  }
  await markEmailsBatched(crm, jobs.map((job) => job.email.id), batch.id, now)
  result.batchId = batch.id
  result.submitted = jobs.length
  return result
}

export interface CollectResult {
  // Batches still being processed
  waiting: number
  drafted: number
  // Batch drafts that broke the copy rules or were declined: redone live
  redoneLive: number
  skipped: number
  // Expired or never returned: sent again next tick
  resent: number
  errors: string[]
}

// One returned draft. True when the email is finished with (drafted or
// nothing to draft); false leaves it in its batch for the next tick.
async function handleResult(crm: Crm, item: BatchResult, keys: Keys, out: CollectResult): Promise<boolean> {
  const { type } = item.result
  if (type === 'canceled' || type === 'expired') {
    // Never reached Claude (not billed): sent again next tick
    out.resent++
    return true
  }

  let job: DraftJob
  try {
    job = await buildDraftJob(crm, item.custom_id, keys, { checkCap: false })
  } catch (error) {
    if (!isSkip(error)) throw error
    out.skipped++
    return true
  }
  // Drafted by hand in the pop-up while the batch ran: keep that one
  if (job.email.drafted_at) {
    out.skipped++
    return true
  }

  let attempt: DraftAttempt | undefined
  if (item.result.type === 'succeeded') {
    try {
      attempt = parseDraftMessage(item.result.message, job.input)
    } catch {
      // Declined or unreadable: drafted live below, with the fallback model
    }
  }
  // Passing drafts cost nothing more here; one live retry otherwise, as for
  // the pop-up's drafts
  if (!attempt || draftProblems(attempt, job.input).length > 0) out.redoneLive++
  const draft = await draftWithClaude(job.input, attempt)
  await finishDraft(crm, job, draft)
  out.drafted++
  return true
}

// Saves the drafts of every batch that has ended
export async function collectDraftBatches(
  crm: Crm,
  keys: Keys,
  api: DraftBatchApi = liveBatchApi(),
  now = new Date()
): Promise<CollectResult> {
  const out: CollectResult = { waiting: 0, drafted: 0, redoneLive: 0, skipped: 0, resent: 0, errors: [] }
  const byBatch = new Map<string, { ids: Set<string>; at: number }>()
  for (const email of await fetchBatchedEmails(crm)) {
    const entry = byBatch.get(email.draft_batch_id) ?? { ids: new Set<string>(), at: new Date(email.draft_batch_at).getTime() }
    entry.ids.add(email.id)
    byBatch.set(email.draft_batch_id, entry)
  }

  for (const [batchId, { ids, at }] of byBatch) {
    try {
      const batch = await api.retrieve(batchId)
      if (batch.processing_status !== 'ended') {
        if (now.getTime() - at < BATCH_GIVE_UP_MS) {
          out.waiting++
          continue
        }
        // Stuck: send its drafts again
        out.resent += ids.size
        await clearEmailBatch(crm, [...ids])
        continue
      }

      const done: string[] = []
      const failed = new Set<string>()
      for await (const item of await api.results(batchId)) {
        if (!ids.has(item.custom_id)) continue
        try {
          if (await handleResult(crm, item, keys, out)) done.push(item.custom_id)
        } catch (error) {
          // Stays in its batch: tried again next tick (results last 29 days)
          failed.add(item.custom_id)
          out.errors.push(`Email ${item.custom_id}: ${errorMessage(error)}`)
        }
      }
      // Missing from the results: sent again next tick
      const missing = [...ids].filter((id) => !done.includes(id) && !failed.has(id))
      out.resent += missing.length
      await clearEmailBatch(crm, [...done, ...missing])
    } catch (error) {
      out.errors.push(`Batch ${batchId}: ${errorMessage(error)}`)
      // Results gone (over 29 days) or the batch unknown: send again
      if (now.getTime() - at > BATCH_GIVE_UP_MS) {
        out.resent += ids.size
        await clearEmailBatch(crm, [...ids])
      }
    }
  }
  return out
}
