// The record of senders you erased (review 6b, item 12). Erase deletes a sender's messages, their
// text and every run made for them, but a backup made earlier still holds the messages' rows (the
// sender, subject, attachment names and the AI's draft; never the text), and the inbox reader
// could read the same mail again after a restore. So Erase also keeps a record here, in MarkOS's
// own folder on this computer (support-erased.json, never in the database, so no restore can undo
// it): a salted SHA-256 of the product and address, never the address itself, with when you erased.
//   - At intake (the inbox read and a paste): mail from that sender dated at or before the erase is
//     not kept. Mail they send after it is a new message, and is kept.
//   - At every start (so right after a restore): rows a restore brought back are erased again.
// The salt is made once per install, so the record can't be matched against a list of addresses
// hashed elsewhere.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'

interface ErasedFile { salt: string; senders: Record<string, string> }

export const erasedFile = () => path.join(/*turbopackIgnore: true*/ supportDir(), 'support-erased.json')

function readFile(): ErasedFile | null {
  let raw: string
  try {
    raw = fs.readFileSync(erasedFile(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  const parsed = JSON.parse(raw) as Partial<ErasedFile>
  if (typeof parsed.salt !== 'string' || !parsed.salt || typeof parsed.senders !== 'object' || !parsed.senders) throw new Error('unreadable')
  return { salt: parsed.salt, senders: parsed.senders }
}

function writeFile(next: ErasedFile): void {
  const file = erasedFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* Windows: the folder is already per-user */ }
}

/** The record's key for one sender of one product: never the address itself. */
export function senderHash(salt: string, productId: string, address: string): string {
  return crypto.createHash('sha256').update(`${salt}\n${productId}\n${address.trim().toLowerCase()}`).digest('hex')
}

/** Keeps "this sender was erased at `at`". Throws when the record can't be kept, so Erase never claims more than it did. */
export function recordErased(productId: string, address: string, at: string): void {
  let file: ErasedFile | null
  try {
    file = readFile()
  } catch {
    throw new Error('MarkOS couldn’t read support-erased.json in its folder on this computer, so nothing was erased. Fix or delete that file, then erase again.')
  }
  const next = file ?? { salt: crypto.randomBytes(32).toString('hex'), senders: {} }
  next.senders[senderHash(next.salt, productId, address)] = at
  writeFile(next)
}

/** When this sender was erased, or null. An unreadable record reads as none (intake must go on), and says so in the log. */
export function erasedAt(productId: string, address: string): string | null {
  let file: ErasedFile | null
  try {
    file = readFile()
  } catch {
    console.error('[markos] support-erased.json could not be read; erased senders are not checked until it is fixed')
    return null
  }
  return file ? file.senders[senderHash(file.salt, productId, address)] ?? null : null
}

/** Whether mail from this sender, dated `receivedAt`, is from before you erased them. */
export function erasedBefore(productId: string, address: string, receivedAt: string): boolean {
  const at = erasedAt(productId, address)
  return !!at && Date.parse(receivedAt) <= Date.parse(at)
}

/** Whether any sender was ever erased (the start-up check does nothing without one). */
export function anyErased(): boolean {
  try { return !!readFile() } catch { return false }
}
