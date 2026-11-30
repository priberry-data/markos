import Link from 'next/link'
import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { AutoRefresh } from '@/components/execs/brief-client'
import { ThreadView } from '@/components/asks/thread'
import { getThread } from '@/lib/ui/asks'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

// One conversation: an ask and its follow-ups, read top to bottom like a chat. Any ask's id
// opens its whole thread; Reply in the Ask bar keeps going in it, with whoever worked on it last.
export default async function AskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const thread = await getThread(id)
  if (!thread) notFound()
  const { data: products } = await db().from('products').select('id, name')
  const names = new Map((products ?? []).map(p => [p.id as string, p.name as string]))

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <AutoRefresh active={thread.asks.some(a => a.state.word === 'Working')} every={5000} />
      <Link href={hrefFor('asks')} className="text-sm text-mk-accent-soft hover:underline">← All asks</Link>
      <h1 className="sr-only">Your ask and its replies</h1>
      <ThreadView thread={thread} products={names} />
    </div>
  )
}
