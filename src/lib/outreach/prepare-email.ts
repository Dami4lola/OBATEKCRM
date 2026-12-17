import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json, Lead, LeadSignal, OutreachEmail, OutreachHook } from '@/types/database'
import {
  countDraftsSince,
  fetchCopyExamples,
  fetchCopyRules,
  fetchLead,
  fetchOutreachEmail,
  fetchSettings,
  fetchSignalsForLead,
  markRunAwaitingReview,
  saveCopyFeedback,
  updateOutreachEmail,
} from './adapters/obatek-crm'
import { parseAudit, primaryHook, type SiteAudit } from './audit-findings'
import { draftWithClaude, type Draft, type DraftInput } from './copywriter'
import { checkAndSaveEmail, runLeadAudit } from './run-audit'
import { mailDomainChecker, NO_MAIL_REASON } from './mail-domain'
import type { OutreachSettings } from './settings'
import { parseSteps, renderSteps, templateFor, templateVars, type PrepareEmailResult } from './templates'

// One lead's draft: refresh the site check if needed, then Claude drafts the
// subject + opener and the template is filled in (§8). Used by
// /api/outreach/prepare (the Write step) and the scheduler's tick.

type Crm = SupabaseClient<Database>

// A job post older than this no longer leads the email
const SIGNAL_MAX_AGE_DAYS = 30

export class PrepareError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export interface PrepareFeedback {
  note: string
  remember: boolean
  onlyVertical: boolean
  // What's on screen now, which may have unsaved edits
  subject?: string
  opener?: string
}

export interface PrepareOptions {
  feedback?: PrepareFeedback
  placesKey: string | undefined
  pagespeedKey: string | undefined
}

// The email and its lead, if it can be drafted
async function loadDraftable(crm: Crm, emailId: string) {
  const email = await fetchOutreachEmail(crm, emailId)
  if (!email) throw new PrepareError('Email not found', 404)
  if (email.status !== 'draft') {
    throw new PrepareError(`This email is ${email.status}; only drafts can be redrafted`, 409)
  }

  const [lead, settings] = await Promise.all([fetchLead(crm, email.lead_id), fetchSettings(crm)])
  if (!lead) throw new PrepareError('Lead not found', 404)
  return { email, lead, settings }
}

// Cost guard, counted since local midnight
// pendingToday: drafts already sent off in a batch today, not saved yet
async function checkDraftCap(crm: Crm, settings: OutreachSettings, pendingToday = 0) {
  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)
  if ((await countDraftsSince(crm, startOfDay)) + pendingToday >= settings.draft_daily_cap) {
    throw new PrepareError(
      `Daily limit of ${settings.draft_daily_cap} Claude drafts reached. Try again tomorrow or raise draft_daily_cap.`,
      429
    )
  }
}

// The lead's site check, run again if it's missing or old
async function currentAudit(
  crm: Crm,
  lead: Lead,
  settings: OutreachSettings,
  { placesKey, pagespeedKey }: Pick<PrepareOptions, 'placesKey' | 'pagespeedKey'>
) {
  const audit = parseAudit(lead.audit)
  const maxAgeMs = settings.audit_max_age_days * 86_400_000
  if (!audit || Date.now() - new Date(audit.audited_at).getTime() > maxAgeMs) {
    return runLeadAudit(crm, lead, {
      checkReviews: false,
      lookupListing: true,
      placesKey,
      pagespeedKey,
    })
  }
  return { lead, audit }
}

function recentJobPost(signals: LeadSignal[]) {
  return signals.find(
    (s): s is LeadSignal & { job_title: string } =>
      s.kind === 'job_post' &&
      s.fit === 'fit' &&
      !!s.job_title &&
      Date.now() - new Date(s.created_at).getTime() <= SIGNAL_MAX_AGE_DAYS * 86_400_000
  )
}

// Software seen in their job posts ("AppFolio, Buildium")
function softwareUsed(signals: LeadSignal[]): string[] {
  return [
    ...new Set(
      signals
        .filter((s) => s.kind === 'technology' && s.fit === 'fit' && s.matched_term)
        .flatMap((s) => (s.matched_term as string).split(', '))
    ),
  ]
}

async function saveDraft(
  crm: Crm,
  email: OutreachEmail,
  lead: Lead,
  settings: OutreachSettings,
  audit: SiteAudit | null,
  hook: OutreachHook,
  draft: Draft
) {
  const template = templateFor(settings.email_templates, lead.vertical)
  const steps = renderSteps(
    template.steps,
    templateVars(lead, { opener: draft.opener, subject: draft.subject, senderName: settings.sender_name })
  )
  return updateOutreachEmail(crm, email.id, {
    audit: (audit ?? {}) as unknown as Json,
    primary_hook: hook,
    opener: draft.opener || null,
    linkedin_draft: draft.linkedin || null,
    steps: steps as unknown as Json,
    // A rejected draft isn't Claude's; whatever Dami writes is "human"
    draft_steps: draft.problems.length ? null : (steps as unknown as Json),
    template_key: template.key,
    model: draft.model,
    author: draft.problems.length ? null : 'claude',
    drafted_at: new Date().toISOString(),
  })
}

// Everything a draft needs before Claude is asked: the lead's site check,
// the email domain check, signals, examples and rules. Shared by the
// pop-up (prepareEmail) and the scheduler's half-price batches.
export interface DraftJob {
  email: OutreachEmail
  lead: Lead
  settings: OutreachSettings
  audit: SiteAudit | null
  hook: OutreachHook
  input: DraftInput
}

export async function buildDraftJob(
  crm: Crm,
  emailId: string,
  { feedback, placesKey, pagespeedKey }: PrepareOptions,
  // Off when a batch result comes back: the draft was counted when it was sent
  { checkCap = true, pendingToday = 0 }: { checkCap?: boolean; pendingToday?: number } = {}
): Promise<DraftJob> {
  const { email, lead: found, settings } = await loadDraftable(crm, emailId)
  if (checkCap) await checkDraftCap(crm, settings, pendingToday)
  const audited = await currentAudit(crm, found, settings, { placesKey, pagespeedKey })
  const audit = audited.audit
  // A domain with no mail server bounces every email: stop before Claude is paid
  const { lead, result: emailCheck } = await checkAndSaveEmail(crm, audited.lead, mailDomainChecker())
  if (emailCheck === 'no_mail') {
    await updateOutreachEmail(crm, email.id, { status: 'blocked', blocked_reason: NO_MAIL_REASON })
    throw new PrepareError(`${NO_MAIL_REASON}. Find another address or call them.`, 422)
  }

  // A recent job post beats anything the site check found (§3)
  const signals = await fetchSignalsForLead(crm, lead.id, 10)
  const signal = recentJobPost(signals)
  const hook = signal ? 'job_post' : audit ? primaryHook(audit, lead.vertical) : 'generic'

  const [examples, rules] = await Promise.all([
    fetchCopyExamples(crm, lead.vertical, settings.example_max_in_prompt),
    fetchCopyRules(crm, lead.vertical),
  ])
  const input: DraftInput = {
    model: settings.copy_model,
    lead,
    audit,
    hook,
    offer: settings.offer_description,
    examples,
    rules,
    signal: signal && { job_title: signal.job_title, posted_at: signal.posted_at, excerpt: signal.excerpt },
    software: softwareUsed(signals),
    revision: feedback && {
      subject: feedback.subject ?? parseSteps(email.steps)[0]?.subject ?? '',
      opener: feedback.opener ?? email.opener ?? '',
      feedback: feedback.note,
    },
  }
  return { email, lead, settings, audit, hook, input }
}

// Saves Claude's draft (or the empty one Dami fills in) into the email
export async function finishDraft(
  crm: Crm,
  { email, lead, settings, audit, hook }: DraftJob,
  draft: Draft,
  feedback?: PrepareFeedback
): Promise<PrepareEmailResult> {
  // Saved once the redraft worked, so a retry doesn't store it twice
  if (feedback) {
    await saveCopyFeedback(crm, {
      note: feedback.note,
      vertical: feedback.onlyVertical ? lead.vertical : null,
      active: feedback.remember,
      email_id: email.id,
    })
  }

  const updated = await saveDraft(crm, email, lead, settings, audit, hook, draft)
  if (email.run_id) await markRunAwaitingReview(crm, email.run_id)

  return { email: updated, lead, problems: draft.problems }
}

export async function prepareEmail(crm: Crm, emailId: string, options: PrepareOptions): Promise<PrepareEmailResult> {
  const job = await buildDraftJob(crm, emailId, options)
  const draft = await draftWithClaude(job.input)
  return finishDraft(crm, job, draft, options.feedback)
}
