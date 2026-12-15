import { ConfirmForm, type ConfirmType } from './confirm-form'

const CONFIRM_TYPES: string[] = ['recovery', 'invite'] satisfies ConfirmType[]

// The link in the "Reset Password" and "Invite user" emails (Supabase → Authentication →
// Emails) opens this page:
//   {{ .SiteURL }}/confirm?token_hash={{ .TokenHash }}&type=recovery
//   {{ .SiteURL }}/confirm?token_hash={{ .TokenHash }}&type=invite
// Unlike {{ .ConfirmationURL }}, it works in any browser, not only the one that asked for the
// email. And the token is used only when the person clicks the button, so a mail scanner
// (Microsoft 365 Safe Links) opening the link first doesn't use it up.
export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ token_hash?: string; type?: string }>
}) {
  const { token_hash, type } = await searchParams
  return <ConfirmForm tokenHash={token_hash ?? ''} type={type && CONFIRM_TYPES.includes(type) ? (type as ConfirmType) : null} />
}
