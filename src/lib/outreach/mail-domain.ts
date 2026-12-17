import { Resolver } from 'node:dns/promises'
import type { EmailCheck, LeadUpdate } from '@/types/database'
import { emailDomain } from './compliance'

// Can this email's domain receive mail at all? (028_email_check.sql)
// Server only (node:dns). Free: one DNS lookup per domain.
//
// It catches domains with no mail server, which bounce after Microsoft has
// retried for a day. It can't tell whether a mailbox exists on a working
// domain (info@ at a real Google Workspace). That takes a paid verifier,
// which goes in checkEmailAddress() below and saves email_check = 'invalid'.

export type MailDomainStatus = 'ok' | 'no_mail' | 'unknown'

export interface MxResolver {
  resolveMx(domain: string): Promise<{ exchange: string; priority: number }[]>
}

// Errors that mean "this domain has no mail records", not "DNS had a problem"
const NO_RECORDS = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN'])

function defaultResolver(): MxResolver {
  return new Resolver({ timeout: 5000, tries: 2 })
}

export async function checkMailDomain(domain: string, resolver: MxResolver = defaultResolver()): Promise<MailDomainStatus> {
  const name = domain.trim().toLowerCase().replace(/\.$/, '')
  if (!name || !name.includes('.')) return 'no_mail'
  try {
    const records = await resolver.resolveMx(name)
    // A "null MX" (RFC 7505) says outright that the domain takes no mail.
    // No MX at all counts the same, even with a website: that's what bounced.
    const real = records.filter((r) => r.exchange && r.exchange !== '.')
    return real.length > 0 ? 'ok' : 'no_mail'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    return code && NO_RECORDS.has(code) ? 'no_mail' : 'unknown'
  }
}

// One lookup per domain for a run (a send tick, a batch of site checks)
export function mailDomainChecker(resolver: MxResolver = defaultResolver()) {
  const seen = new Map<string, Promise<MailDomainStatus>>()
  return (email: string): Promise<MailDomainStatus> => {
    const domain = emailDomain(email) ?? ''
    let status = seen.get(domain)
    if (!status) {
      status = checkMailDomain(domain, resolver)
      seen.set(domain, status)
    }
    return status
  }
}

export type MailChecker = ReturnType<typeof mailDomainChecker>

// The whole check for one address. A paid mailbox verifier slots in here
// later: after the domain passes, ask it and return 'invalid' for a mailbox
// that doesn't exist.
export async function checkEmailAddress(email: string, check: MailChecker): Promise<EmailCheck | null> {
  const status = await check(email)
  if (status === 'unknown') return null
  return status
}

// What to save on the lead: the result, and which address it's for
export function emailCheckUpdate(email: string, result: EmailCheck, now = new Date()): LeadUpdate {
  return {
    email_check: result,
    email_checked_address: email.trim().toLowerCase(),
    email_checked_at: now.toISOString(),
  }
}

export const NO_MAIL_REASON = "Their email domain can't receive mail (no MX record)"
