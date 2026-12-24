'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { CandidateNameSchema, CategorySchema, type Category } from '@/lib/core/scan'
import { currentUser } from '@/lib/db/auth'
import { saveName, unsaveName } from '@/lib/db/history'

const SaveSchema = z.object({
  name: CandidateNameSchema,
  category: CategorySchema,
  note: z.string().max(500).optional(),
})

/**
 * Saved names require an account.
 *
 * A guest identity is derived from an IP hash, which changes with the network.
 * Hanging a durable list off something that impermanent would quietly lose
 * people's work, so this is the one feature that genuinely needs signing in.
 */
export async function addSavedName(
  name: string,
  category: Category,
  note?: string,
): Promise<{ ok: boolean; error?: string; needsAccount?: boolean }> {
  const user = await currentUser()
  if (user === undefined) {
    return { ok: false, needsAccount: true, error: 'Sign in to save names.' }
  }
  // A server action is a public endpoint: its types are not enforced on the wire.
  const parsed = SaveSchema.safeParse({ name, category, note })
  if (!parsed.success) return { ok: false, error: 'That name could not be saved.' }
  const ok = await saveName(user.id, parsed.data.name, parsed.data.category, parsed.data.note)
  if (ok) revalidatePath('/saved')
  return ok ? { ok } : { ok, error: 'That name could not be saved.' }
}

export async function removeSavedName(id: string): Promise<{ ok: boolean }> {
  const user = await currentUser()
  if (user === undefined) return { ok: false }
  const ok = await unsaveName(id)
  if (ok) revalidatePath('/saved')
  return { ok }
}
