import { beforeEach, describe, expect, it, vi } from 'vitest'

// The database and the live Claude call are stood in for; the batch logic,
// the request shape and the draft parsing are the real code
vi.mock('@/lib/outreach/adapters/obatek-crm', () => ({
  fetchUndraftedEmailIds: vi.fn(),
  fetchBatchedEmails: vi.fn(),
  markEmailsBatched: vi.fn(),
  clearEmailBatch: vi.fn(),
}))
vi.mock('@/lib/outreach/prepare-email', () => {
  class PrepareError extends Error {
    constructor(message: string, readonly status: number) {
      super(message)
    }
  }
  return { PrepareError, buildDraftJob: vi.fn(), finishDraft: vi.fn() }
})
vi.mock('@/lib/outreach/copywriter', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/outreach/copywriter')>()
  return { ...real, draftWithClaude: vi.fn(real.draftWithClaude), anthropic: vi.fn() }
})

import * as crmApi from '@/lib/outreach/adapters/obatek-crm'
import * as prepare from '@/lib/outreach/prepare-email'
import * as copy from '@/lib/outreach/copywriter'
import { collectDraftBatches, submitDraftBatch, type BatchResult, type DraftBatchApi } from '@/lib/outreach/draft-batches'
import type { DraftInput } from '@/lib/outreach/copywriter'

const crm = {} as never
const keys = { placesKey: undefined, pagespeedKey: undefined }
const NOW = new Date('2026-12-17T15:00:00Z')

const input: DraftInput = {
  model: 'claude-opus-5-5',
  lead: { company_name: 'Acme Care', contact_name: 'Sam Lee', owner_name: 'Sam Lee', job_title: null, city: 'Ottawa', vertical: 'home_care', google_rating: null, google_review_count: null },
  audit: null,
  hook: 'generic',
  offer: '',
  examples: [],
  rules: [],
}

function job(id: string, drafted_at: string | null = null) {
  return { email: { id, drafted_at, run_id: null }, lead: {}, settings: {}, audit: null, hook: 'generic', input } as never
}

const GOOD = { subject: 'after-hours calls at acme', opener: 'Families often call Acme Care after the office closes, when nobody is there to answer.' }

function message(text: string, stop_reason = 'end_turn') {
  return { stop_reason, model: 'claude-opus-5-5', content: [{ type: 'text', text }] }
}

function fakeApi(status: string, results: BatchResult[]): DraftBatchApi & { create: ReturnType<typeof vi.fn> } {
  return {
    create: vi.fn(async () => ({ id: 'msgbatch_1' })),
    retrieve: vi.fn(async () => ({ processing_status: status, created_at: NOW.toISOString() })),
    results: vi.fn(async () =>
      (async function* () {
        yield* results
      })()
    ),
  }
}

const realDraft = (await vi.importActual<typeof import('@/lib/outreach/copywriter')>('@/lib/outreach/copywriter')).draftWithClaude

beforeEach(() => {
  vi.mocked(crmApi.fetchBatchedEmails).mockReset().mockResolvedValue([])
  vi.mocked(crmApi.clearEmailBatch).mockReset()
  vi.mocked(crmApi.markEmailsBatched).mockReset()
  vi.mocked(prepare.buildDraftJob).mockReset().mockImplementation(async (_crm, id) => job(id))
  vi.mocked(prepare.finishDraft).mockReset()
  vi.mocked(copy.draftWithClaude).mockReset().mockImplementation(realDraft)
})

describe('submitDraftBatch', () => {
  it('sends the undrafted emails off as one batch, without the live-only fallback', async () => {
    vi.mocked(crmApi.fetchUndraftedEmailIds).mockResolvedValue(['e1', 'e2'])
    const api = fakeApi('in_progress', [])
    const result = await submitDraftBatch(crm, 5, keys, api, NOW)

    expect(result).toMatchObject({ batchId: 'msgbatch_1', submitted: 2 })
    expect(crmApi.fetchUndraftedEmailIds).toHaveBeenCalledWith(crm, 5, { notInBatch: true })
    const requests = api.create.mock.calls[0][0]
    expect(requests.map((r: { custom_id: string }) => r.custom_id)).toEqual(['e1', 'e2'])
    expect(requests[0].params).not.toHaveProperty('fallbacks')
    expect(requests[0].params).not.toHaveProperty('betas')
    expect(requests[0].params.output_config.format.type).toBe('json_schema')
    // Plain JSON only: the SDK's local parse function isn't sent
    expect(requests[0].params.output_config.format).not.toHaveProperty('parse')
    expect(crmApi.markEmailsBatched).toHaveBeenCalledWith(crm, ['e1', 'e2'], 'msgbatch_1', NOW)
  })

  it('skips emails with nothing to draft, and stops at the daily cap', async () => {
    vi.mocked(crmApi.fetchUndraftedEmailIds).mockResolvedValue(['gone', 'e1', 'capped'])
    vi.mocked(prepare.buildDraftJob).mockImplementation(async (_crm, id) => {
      if (id === 'gone') throw new prepare.PrepareError('Lead not found', 404)
      if (id === 'capped') throw new prepare.PrepareError('Daily limit reached', 429)
      return job(id)
    })
    const api = fakeApi('in_progress', [])
    const result = await submitDraftBatch(crm, 5, keys, api, NOW)
    expect(result).toMatchObject({ submitted: 1, skipped: 1, stopped: 'Daily limit reached' })
  })

  it('counts drafts already sent off today towards the cap', async () => {
    vi.mocked(crmApi.fetchUndraftedEmailIds).mockResolvedValue(['e1'])
    vi.mocked(crmApi.fetchBatchedEmails).mockResolvedValue([
      { id: 'x', draft_batch_id: 'b0', draft_batch_at: NOW.toISOString() },
      { id: 'y', draft_batch_id: 'b0', draft_batch_at: '2026-12-01T10:00:00Z' },
    ])
    await submitDraftBatch(crm, 5, keys, fakeApi('in_progress', []), NOW)
    expect(prepare.buildDraftJob).toHaveBeenCalledWith(crm, 'e1', keys, { pendingToday: 1 })
  })

  it('drafts live, as before, when Anthropic refuses the batch', async () => {
    vi.mocked(crmApi.fetchUndraftedEmailIds).mockResolvedValue(['e1'])
    vi.mocked(copy.draftWithClaude).mockResolvedValue({ ...GOOD, linkedin: '', model: 'claude-opus-5-5', problems: [] })
    const api = fakeApi('in_progress', [])
    api.create.mockRejectedValue(new Error('400 invalid_request_error'))
    const result = await submitDraftBatch(crm, 5, keys, api, NOW)
    expect(result).toMatchObject({ batchId: null, draftedLive: 1, batchError: '400 invalid_request_error' })
    expect(prepare.finishDraft).toHaveBeenCalledTimes(1)
    expect(crmApi.markEmailsBatched).not.toHaveBeenCalled()
  })

  it('does nothing when no drafts are due', async () => {
    vi.mocked(crmApi.fetchUndraftedEmailIds).mockResolvedValue([])
    const api = fakeApi('in_progress', [])
    expect((await submitDraftBatch(crm, 5, keys, api, NOW)).batchId).toBeNull()
    expect(api.create).not.toHaveBeenCalled()
  })
})

describe('collectDraftBatches', () => {
  const pending = (ids: string[], at = NOW.toISOString()) =>
    vi.mocked(crmApi.fetchBatchedEmails).mockResolvedValue(ids.map((id) => ({ id, draft_batch_id: 'msgbatch_1', draft_batch_at: at })))

  it('leaves a batch that is still running', async () => {
    pending(['e1'])
    const out = await collectDraftBatches(crm, keys, fakeApi('in_progress', []), NOW)
    expect(out.waiting).toBe(1)
    expect(crmApi.clearEmailBatch).not.toHaveBeenCalled()
  })

  it('saves a good draft with no extra Claude call', async () => {
    pending(['e1'])
    const api = fakeApi('ended', [{ custom_id: 'e1', result: { type: 'succeeded', message: message(JSON.stringify(GOOD)) } }])
    const out = await collectDraftBatches(crm, keys, api, NOW)
    expect(out).toMatchObject({ drafted: 1, redoneLive: 0 })
    const saved = vi.mocked(prepare.finishDraft).mock.calls[0][2]
    expect(saved).toMatchObject({ subject: GOOD.subject, opener: GOOD.opener, problems: [] })
    expect(prepare.buildDraftJob).toHaveBeenCalledWith(crm, 'e1', keys, { checkCap: false })
    expect(crmApi.clearEmailBatch).toHaveBeenCalledWith(crm, ['e1'])
  })

  it('redoes a declined or broken draft live', async () => {
    pending(['e1', 'e2'])
    vi.mocked(copy.draftWithClaude).mockResolvedValue({ ...GOOD, linkedin: '', model: 'claude-opus-5-5', problems: [] })
    const api = fakeApi('ended', [
      { custom_id: 'e1', result: { type: 'succeeded', message: message('', 'refusal') } },
      { custom_id: 'e2', result: { type: 'errored' } },
    ])
    const out = await collectDraftBatches(crm, keys, api, NOW)
    expect(out).toMatchObject({ drafted: 2, redoneLive: 2 })
    // No batch attempt to reuse: a full live draft
    expect(vi.mocked(copy.draftWithClaude).mock.calls.every((call) => call[1] === undefined)).toBe(true)
  })

  it('passes a draft that breaks the copy rules on for one live retry', async () => {
    pending(['e1'])
    vi.mocked(copy.draftWithClaude).mockResolvedValue({ ...GOOD, linkedin: '', model: 'claude-opus-5-5', problems: [] })
    const broken = { subject: 'quick question', opener: 'Hope you are well! Visit www.example.com' }
    const api = fakeApi('ended', [{ custom_id: 'e1', result: { type: 'succeeded', message: message(JSON.stringify(broken)) } }])
    const out = await collectDraftBatches(crm, keys, api, NOW)
    expect(out.redoneLive).toBe(1)
    expect(vi.mocked(copy.draftWithClaude).mock.calls[0][1]).toMatchObject(broken)
  })

  it('sends expired drafts and ones missing from the results again', async () => {
    pending(['e1', 'e2'])
    const api = fakeApi('ended', [{ custom_id: 'e1', result: { type: 'expired' } }])
    const out = await collectDraftBatches(crm, keys, api, NOW)
    expect(out).toMatchObject({ drafted: 0, resent: 2 })
    expect(crmApi.clearEmailBatch).toHaveBeenCalledWith(crm, ['e1', 'e2'])
    expect(prepare.finishDraft).not.toHaveBeenCalled()
  })

  it("doesn't overwrite a draft made by hand while the batch ran", async () => {
    pending(['e1'])
    vi.mocked(prepare.buildDraftJob).mockResolvedValue(job('e1', NOW.toISOString()))
    const api = fakeApi('ended', [{ custom_id: 'e1', result: { type: 'succeeded', message: message(JSON.stringify(GOOD)) } }])
    const out = await collectDraftBatches(crm, keys, api, NOW)
    expect(out).toMatchObject({ drafted: 0, skipped: 1 })
    expect(prepare.finishDraft).not.toHaveBeenCalled()
  })

  it('keeps a draft in its batch when saving fails, to try next tick', async () => {
    pending(['e1'])
    vi.mocked(prepare.finishDraft).mockRejectedValue(new Error('db down'))
    const api = fakeApi('ended', [{ custom_id: 'e1', result: { type: 'succeeded', message: message(JSON.stringify(GOOD)) } }])
    const out = await collectDraftBatches(crm, keys, api, NOW)
    expect(out.errors[0]).toContain('db down')
    expect(crmApi.clearEmailBatch).toHaveBeenCalledWith(crm, [])
  })

  it('gives up on a batch stuck past a day and sends it again', async () => {
    pending(['e1'], '2026-12-16T10:00:00Z')
    const out = await collectDraftBatches(crm, keys, fakeApi('in_progress', []), NOW)
    expect(out.resent).toBe(1)
    expect(crmApi.clearEmailBatch).toHaveBeenCalledWith(crm, ['e1'])
  })
})

describe('parseDraftMessage', () => {
  it('reads a draft and rejects bad output', () => {
    expect(copy.parseDraftMessage(message(JSON.stringify(GOOD)), input)).toMatchObject(GOOD)
    expect(() => copy.parseDraftMessage(message('not json'), input)).toThrow()
    expect(() => copy.parseDraftMessage(message(JSON.stringify({ subject: 'x' })), input)).toThrow()
    expect(() => copy.parseDraftMessage(message('', 'refusal'), input)).toThrow(/declined/)
  })
})
