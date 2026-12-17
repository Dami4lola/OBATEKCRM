import { describe, expect, it, vi } from 'vitest'
import { checkAssignees, withAssignees } from '@/lib/leads/assign'

// A stand-in for the Supabase client: only rpc() is used
function fakeSupabase(result: { data?: unknown; error?: { message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null })
  return { client: { rpc } as never, rpc }
}

describe('withAssignees', () => {
  it('leaves rows alone for the rotation', async () => {
    const { client, rpc } = fakeSupabase({})
    const rows = [{ contact_name: 'A' }]
    expect(await withAssignees(client, rows)).toBe(rows)
    expect(await withAssignees(client, rows, [])).toBe(rows)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('sets an owner on each row, in the order the database gives', async () => {
    const { client, rpc } = fakeSupabase({ data: ['u1', 'u2', 'u1'] })
    const rows = [{ contact_name: 'A' }, { contact_name: 'B' }, { contact_name: 'C' }]
    expect(await withAssignees(client, rows, ['u1', 'u2'])).toEqual([
      { contact_name: 'A', assigned_to: 'u1' },
      { contact_name: 'B', assigned_to: 'u2' },
      { contact_name: 'C', assigned_to: 'u1' },
    ])
    expect(rpc).toHaveBeenCalledWith('pick_assignees', { p_user_ids: ['u1', 'u2'], p_count: 3 })
  })

  it('fails rather than adding leads with the wrong owners', async () => {
    await expect(withAssignees(fakeSupabase({ error: { message: 'No access' } }).client, [{}], ['u1'])).rejects.toBeTruthy()
    await expect(withAssignees(fakeSupabase({ data: [] }).client, [{}], ['u1'])).rejects.toThrow()
  })
})

describe('checkAssignees', () => {
  it('passes the rotation without asking the database', async () => {
    const { client, rpc } = fakeSupabase({})
    expect(await checkAssignees(client, undefined)).toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('returns the database refusal', async () => {
    const { client } = fakeSupabase({ error: { message: "That person isn't on the team" } })
    expect(await checkAssignees(client, ['x'])).toBe("That person isn't on the team")
  })
})
