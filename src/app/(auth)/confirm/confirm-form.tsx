'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { KeyRound, Loader2 } from 'lucide-react'

export type ConfirmType = 'recovery' | 'invite'

const COPY: Record<ConfirmType, { title: string; description: string; button: string }> = {
  recovery: {
    title: 'Reset your password',
    description: 'Continue to choose a new password for your Obatek account.',
    button: 'Continue',
  },
  invite: {
    title: 'Join Obatek',
    description: 'Continue to set a password and sign in.',
    button: 'Accept invite',
  },
}

export function ConfirmForm({ tokenHash, type }: { tokenHash: string; type: ConfirmType | null }) {
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(!tokenHash || !type)
  const router = useRouter()

  const confirm = async () => {
    if (!type) return
    setLoading(true)
    try {
      // Signs the person in (session cookies), then they set a password
      const { error } = await createClient().auth.verifyOtp({ token_hash: tokenHash, type })
      if (error) {
        setFailed(true)
      } else {
        router.push('/reset-password')
        router.refresh()
        return
      }
    } catch {
      setFailed(true)
    }
    setLoading(false)
  }

  if (failed) {
    return (
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1 text-center">
          <CardTitle className="text-2xl font-bold">Link expired</CardTitle>
          <CardDescription>
            That link is invalid, has already been used, or has expired. Request a new one.
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex flex-col gap-2">
          <Button asChild className="w-full">
            <Link href="/forgot-password">Send a new reset link</Link>
          </Button>
          <Link href="/login" className="text-sm text-muted-foreground hover:underline">
            Back to sign in
          </Link>
        </CardFooter>
      </Card>
    )
  }

  const copy = COPY[type!]
  return (
    <Card className="w-full max-w-md">
      <CardHeader className="space-y-1 text-center">
        <KeyRound className="mx-auto h-10 w-10 text-primary" />
        <CardTitle className="text-2xl font-bold">{copy.title}</CardTitle>
        <CardDescription>{copy.description}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button className="w-full" onClick={confirm} disabled={loading}>
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {copy.button}
        </Button>
      </CardContent>
    </Card>
  )
}
