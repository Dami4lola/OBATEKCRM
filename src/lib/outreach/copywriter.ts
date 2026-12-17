import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import type { Lead, OutreachHook } from '@/types/database'
import { auditFindings, HOOK_LABELS, type SiteAudit } from './audit-findings'
import { BIG_CLIENT_NOTE } from './agency'
import { COPY_SYSTEM_PROMPT } from './prompts/copy-system'
import { firstName, wordCount } from './templates'

// Claude writes the subject and opening line for one lead (§8). Server only:
// it needs ANTHROPIC_API_KEY.

const DraftSchema = z.object({
  subject: z.string(),
  opener: z.string(),
})

// Leads with a buying signal also get a LinkedIn note, sent by hand
const SignalDraftSchema = DraftSchema.extend({ linkedin: z.string() })

// LinkedIn's limit for a connection note
export const LINKEDIN_NOTE_MAX = 300

export interface CopyExample {
  vertical: string | null
  subject: string
  opener: string
}

export interface DraftInput {
  model: string
  lead: Pick<Lead, 'company_name' | 'contact_name' | 'owner_name' | 'job_title' | 'city' | 'vertical' | 'google_rating' | 'google_review_count'>
  audit: SiteAudit | null
  hook: OutreachHook
  offer: string
  examples: CopyExample[]
  // Standing writing rules from the team (copy_feedback, active)
  rules: string[]
  // Redraft of an earlier draft with the team's feedback on it
  revision?: { subject: string; opener: string; feedback: string }
  // The job post that makes this lead worth writing to now (§3)
  signal?: BuyingSignalBrief | null
  // Software their job posts show they use ("AppFolio")
  software?: string[]
}

export interface BuyingSignalBrief {
  job_title: string
  posted_at: string | null
  excerpt: string | null
}

export interface Draft {
  subject: string
  opener: string
  // Empty unless the lead has a buying signal
  linkedin: string
  model: string
  // Problems that made us discard Claude's text, if any
  problems: string[]
}

const CONTACT_DETAILS = /https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+|\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/i
const BANNED_PHRASES = /hope (you|this)|came across|quick question|i love|amazing|!/i
// The site check misses forms that load later, so "you have no X" is often
// wrong and the owner knows it
const ABSENCE_CLAIM =
  /\bthere(?:'s|’s| is| are)\s+no\b|\bno way (?:to|for)\b|\b(?:doesn|don)(?:'|’)?t\s+have\b|\b(?:does|do) not\s+have\b|\b(?:can(?:'|’)?t|cannot|can not)\s+(?:book|request|get|schedule|find|reach)\b/i

// Checks the draft against the copy rules; untrusted page text reaches the
// model, so nothing that fails here is used (§16 S3)
export function draftProblems(
  draft: { subject: string; opener: string; linkedin?: string },
  { hook, signal }: { hook?: OutreachHook; signal?: BuyingSignalBrief | null } = {}
): string[] {
  const problems: string[] = []
  const subject = draft.subject.trim()
  const opener = draft.opener.trim()

  const subjectWords = wordCount(subject)
  if (subjectWords < 2 || subjectWords > 6) problems.push('Subject should be 2–5 words')
  if (subject.length > 60) problems.push('Subject is too long')
  if (CONTACT_DETAILS.test(subject) || /[!?]$/.test(subject)) problems.push('Subject has links, contact details or end punctuation')

  if (opener.length < 20) problems.push('Opener is too short')
  if (wordCount(opener) > 45 || opener.length > 320) problems.push('Opener is too long')
  if ((opener.match(/[.!?](\s|$)/g) ?? []).length > 2) problems.push('Opener has more than two sentences')
  if (CONTACT_DETAILS.test(opener)) problems.push('Opener has links or contact details')
  if (BANNED_PHRASES.test(opener)) problems.push('Opener uses a banned phrase')
  // A confirmed missing website is the one absence we can state
  if (hook !== 'no_site' && ABSENCE_CLAIM.test(opener)) {
    problems.push('Opener claims something is missing; describe what their current process costs them instead')
  }
  if (/^(hi|hey|hello|dear)\b/i.test(opener)) problems.push('Opener repeats the greeting')

  if (signal) {
    const note = (draft.linkedin ?? '').trim()
    if (note.length < 20) problems.push('LinkedIn note is missing or too short')
    if (note.length > LINKEDIN_NOTE_MAX) problems.push(`LinkedIn note is over ${LINKEDIN_NOTE_MAX} characters`)
    if (CONTACT_DETAILS.test(note)) problems.push('LinkedIn note has links or contact details')
    if (BANNED_PHRASES.test(note)) problems.push('LinkedIn note uses a banned phrase')
  }
  return problems
}

// Untrusted text goes in as quoted data, trimmed and without markup
function quoted(text: string, max = 300): string {
  return text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function leadBrief({ lead, audit, hook, offer, examples, revision, signal, software }: DraftInput): string {
  const findings = audit
    ? auditFindings(audit, lead.vertical).filter((f) => !f.startsWith('Owner (from site') && !f.startsWith(BIG_CLIENT_NOTE))
    : []
  const reviews = audit?.slow_callback_reviews ?? []
  const lines = [
    '<lead>',
    `Business: ${quoted(lead.company_name || lead.contact_name, 120)}`,
    `First name to greet: ${firstName(lead)}`,
    lead.job_title ? `Their role: ${quoted(lead.job_title, 80)}` : null,
    lead.city ? `City: ${quoted(lead.city, 60)}` : null,
    lead.vertical === 'agency'
      ? 'Business type: marketing agency'
      : lead.vertical === 'property'
        ? 'Business type: property management or real estate brokerage'
        : lead.vertical === 'home_care'
        ? 'Business type: home care agency (non-medical senior care)'
        : lead.vertical
        ? `Trade: ${lead.vertical.replace(/_/g, ' ')}`
        : null,
    lead.google_rating != null
      ? `Google rating: ${lead.google_rating} from ${lead.google_review_count ?? 0} reviews`
      : null,
    software?.length ? `Uses: ${software.map((s) => quoted(s, 40)).join(', ')}` : null,
    '</lead>',
    '',
    `<primary_angle>${HOOK_LABELS[hook]}</primary_angle>`,
    '',
    '<website_findings>',
    ...(findings.length ? findings.map((f) => `- ${quoted(f, 200)}`) : ['- No site check available']),
    '</website_findings>',
  ]
  if (signal) {
    lines.push(
      '',
      '<buying_signal>',
      `Job post: ${quoted(signal.job_title, 120)}`,
      signal.posted_at ? `Posted: ${signal.posted_at}` : null,
      signal.excerpt ? `From the post: "${quoted(signal.excerpt, 500)}"` : null,
      '</buying_signal>'
    )
  }
  if (reviews.length) {
    lines.push('', '<review_snippets>', ...reviews.map((r) => `- "${quoted(r, 200)}"`), '</review_snippets>')
  }
  if (offer.trim()) lines.push('', `<what_obatek_offers>${quoted(offer, 600)}</what_obatek_offers>`)
  if (examples.length) {
    lines.push(
      '',
      '<examples>',
      ...examples.map((e) => `- subject: "${quoted(e.subject, 80)}" | opener: "${quoted(e.opener, 320)}"`),
      '</examples>'
    )
  }
  if (revision) {
    lines.push(
      '',
      '<previous_draft>',
      `subject: ${quoted(revision.subject, 80)}`,
      `opener: ${quoted(revision.opener, 320)}`,
      '</previous_draft>',
      '',
      `<feedback_from_dami>${quoted(revision.feedback, 500)}</feedback_from_dami>`,
      '',
      signal
        ? 'Rewrite the subject, opener and LinkedIn note for this lead using the feedback.'
        : 'Rewrite the subject and opener for this lead using the feedback.'
    )
  } else {
    lines.push('', signal ? 'Write the subject, opener and LinkedIn note for this lead.' : 'Write the subject and opener for this lead.')
  }
  return lines.filter((line) => line !== null).join('\n')
}

// The fixed prompt plus the team's standing rules. The cache breakpoint sits
// on the last block, so both are cached across a batch.
export function systemBlocks(rules: string[]): Anthropic.Beta.Messages.BetaTextBlockParam[] {
  const blocks: Anthropic.Beta.Messages.BetaTextBlockParam[] = [{ type: 'text', text: COPY_SYSTEM_PROMPT }]
  if (rules.length) {
    blocks.push({
      type: 'text',
      text: `Writing rules from Dami's team:\n${rules.map((rule) => `- ${quoted(rule, 500)}`).join('\n')}`,
    })
  }
  blocks[blocks.length - 1].cache_control = { type: 'ephemeral' }
  return blocks
}

let client: Anthropic | null = null
export function anthropic() {
  // Reads ANTHROPIC_API_KEY from the environment. The SDK default (10 minutes,
  // 2 retries) outlasts the browser, so a stuck call shows an error instead
  client ??= new Anthropic({ timeout: 60_000, maxRetries: 1 })
  return client
}

export type DraftAttempt = { subject: string; opener: string; linkedin?: string; model: string }

function draftSchema(input: DraftInput) {
  return input.signal ? SignalDraftSchema : DraftSchema
}

// The request for one draft. The live call adds the server-side fallback on
// top; batches don't allow it (draft-batches.ts).
export function draftRequestParams(input: DraftInput, feedback: string[]) {
  const content = feedback.length
    ? `${leadBrief(input)}\n\nYour last attempt broke these rules: ${feedback.join('; ')}. Try again.`
    : leadBrief(input)
  const format = betaZodOutputFormat(draftSchema(input))
  return {
    model: input.model,
    max_tokens: 16000,
    system: systemBlocks(input.rules),
    messages: [{ role: 'user' as const, content }],
    output_config: { format: { type: format.type, schema: format.schema }, effort: 'medium' as const },
  }
}

// A returned message (live or from a batch) as a draft attempt
export function parseDraftMessage(
  message: { stop_reason: string | null; model: string; content: { type: string; text?: string }[] },
  input: DraftInput
): DraftAttempt {
  if (message.stop_reason === 'refusal') throw new Error('Claude declined to write this draft')
  const text = message.content.find((block) => block.type === 'text')?.text
  if (!text) throw new Error(`Claude returned no draft (stop reason: ${message.stop_reason})`)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`Claude's draft wasn't valid JSON (stop reason: ${message.stop_reason})`)
  }
  const parsed = draftSchema(input).safeParse(json)
  if (!parsed.success) throw new Error(`Claude's draft was missing fields: ${parsed.error.message}`)
  return { ...parsed.data, model: message.model }
}

async function requestDraft(input: DraftInput, feedback: string[]): Promise<DraftAttempt> {
  const response = await anthropic().beta.messages.create({
    ...draftRequestParams(input, feedback),
    // A declined request is retried on Anthropic's recommended fallback model
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  })
  return parseDraftMessage(response, input)
}

// The finished draft from an attempt that passed the copy rules
function finalDraft(attempt: DraftAttempt, input: DraftInput): Draft {
  return {
    subject: attempt.subject.trim().toLowerCase().replace(/[.!?]+$/, ''),
    opener: attempt.opener.trim(),
    linkedin: input.signal ? (attempt.linkedin ?? '').trim() : '',
    model: attempt.model,
    problems: [],
  }
}

// One retry with the broken rules spelled out; after that the opener is
// left blank for Dami to write. `earlier`: a batch's first attempt, so only
// the retry is made here.
export async function draftWithClaude(input: DraftInput, earlier?: DraftAttempt): Promise<Draft> {
  let attempt = earlier ?? (await requestDraft(input, []))
  let problems = draftProblems(attempt, input)
  if (problems.length) {
    attempt = await requestDraft(input, problems)
    problems = draftProblems(attempt, input)
  }
  if (problems.length) {
    return { subject: '', opener: '', linkedin: '', model: attempt.model, problems }
  }
  return finalDraft(attempt, input)
}
