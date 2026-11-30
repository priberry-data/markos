import { StatusWordChip } from '@/components/shell/status-word'
import type { SeatWord as SeatWordView } from '@/lib/ui/team'
import { cn } from '@/lib/utils'

/** A seat's status: the word with its dot, then the detail. Nothing to do is plain text, no dot. */
export function SeatWord({ word, detail, className }: SeatWordView & { className?: string }) {
  if (!word) return <span className={cn('text-sm text-mk-muted', className)}>{detail}</span>
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <StatusWordChip word={word} />
      {detail && <span className="text-sm text-mk-muted">{detail}</span>}
    </span>
  )
}
