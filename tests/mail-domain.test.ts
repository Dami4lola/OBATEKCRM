import { describe, expect, it, vi } from 'vitest'
import { checkMailDomain, emailCheckUpdate, mailDomainChecker, type MxResolver } from '@/lib/outreach/mail-domain'
import { reachableEmails } from '@/lib/outreach/run-audit'
import { checkLead, emailCheckFor, type ComplianceContext } from '@/lib/outreach/compliance'
import type { Lead } from '@/types/database'

function dnsError(code: string) {
  return Object.assign(new Error(code), { code })
}

// A resolver that answers from a table: records, or an error code
function fakeResolver(table: Record<string, { exchange: string; priority: number }[] | string>): MxResolver & { resolveMx: ReturnType<typeof vi.fn> } {
  return {
    resolveMx: vi.fn(async (domain: string) => {
      const answer = table[domain]
      if (answer === undefined) throw dnsError('ENOTFOUND')
      if (typeof answer === 'string') throw dnsError(answer)
      return answer
    }),
  }
}

const MX = [{ exchange: 'aspmx.l.google.com', priority: 1 }]

describe('checkMailDomain', () => {
  const resolver = fakeResolver({
    'good.com': MX,
    'nomx.com': 'ENODATA',
    'empty.com': [],
    'nullmx.com': [{ exchange: '', priority: 0 }],
    'slow.com': 'ETIMEOUT',
    'broken.com': 'ESERVFAIL',
  })

  it('passes a domain with a mail server', async () => {
    expect(await checkMailDomain('good.com', resolver)).toBe('ok')
    expect(await checkMailDomain(' GOOD.com. ', resolver)).toBe('ok')
  })

  it('fails a domain with no mail server', async () => {
    expect(await checkMailDomain('nomx.com', resolver)).toBe('no_mail')
    expect(await checkMailDomain('missing.com', resolver)).toBe('no_mail')
    expect(await checkMailDomain('empty.com', resolver)).toBe('no_mail')
    expect(await checkMailDomain('nullmx.com', resolver)).toBe('no_mail')
    expect(await checkMailDomain('', resolver)).toBe('no_mail')
  })

  it("doesn't judge when DNS itself has a problem", async () => {
    expect(await checkMailDomain('slow.com', resolver)).toBe('unknown')
    expect(await checkMailDomain('broken.com', resolver)).toBe('unknown')
  })
})

describe('mailDomainChecker', () => {
  it('looks each domain up once', async () => {
    const resolver = fakeResolver({ 'good.com': MX })
    const check = mailDomainChecker(resolver)
    expect(await check('a@good.com')).toBe('ok')
    expect(await check('B@Good.com')).toBe('ok')
    expect(resolver.resolveMx).toHaveBeenCalledTimes(1)
  })
})

describe('reachableEmails (Check sites)', () => {
  it('skips addresses on domains with no mail server, keeping the order', async () => {
    const check = mailDomainChecker(fakeResolver({ 'good.com': MX, 'other.com': MX }))
    expect(await reachableEmails(['info@dead.com', 'hello@good.com', 'x@other.com'], check)).toEqual([
      'hello@good.com',
      'x@other.com',
    ])
  })

  it('keeps an address when DNS could not tell', async () => {
    const check = mailDomainChecker(fakeResolver({ 'slow.com': 'ETIMEOUT' }))
    expect(await reachableEmails(['a@slow.com'], check)).toEqual(['a@slow.com'])
  })
})

describe('the saved result on the lead', () => {
  const ctx: ComplianceContext = {
    suppressedEmails: new Set(),
    suppressedDomains: new Set(),
    lastSentAt: new Map(),
    cooldownDays: 30,
    now: new Date('2026-12-17T12:00:00Z'),
  }
  const lead = (fields: Partial<Lead>) =>
    ({ id: 'l1', email: 'info@dead.com', email_source: 'website', country: 'US', website: 'dead.com', ...fields }) as Lead

  it('blocks a lead whose current address failed', () => {
    const saved = emailCheckUpdate('Info@Dead.com', 'no_mail')
    const warnings = checkLead(lead(saved as Partial<Lead>), ctx)
    expect(warnings.find((w) => w.code === 'no_mail')?.blocking).toBe(true)
  })

  it('ignores a result saved for an older address', () => {
    const saved = emailCheckUpdate('old@dead.com', 'no_mail')
    const current = lead({ ...(saved as Partial<Lead>), email: 'new@good.com' })
    expect(emailCheckFor(current)).toBeNull()
    expect(checkLead(current, ctx).some((w) => w.code === 'no_mail')).toBe(false)
  })

  it('passes a lead never checked (before 028 or before Check sites)', () => {
    expect(checkLead(lead({}), ctx).some((w) => w.code === 'no_mail')).toBe(false)
  })
})
