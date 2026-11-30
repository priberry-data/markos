import { cn } from '@/lib/utils'

// The five status words (design §5): a dot plus the word, never colour alone.
export type StatusWord = 'Working' | 'Needs you' | 'Done' | "Couldn't do it" | 'Off'

const DOT: Record<StatusWord, string> = {
  Working: 'bg-mk-ok mk-breathe',
  'Needs you': 'bg-mk-accent',
  Done: 'bg-mk-muted',
  "Couldn't do it": 'bg-mk-bad',
  Off: 'border border-mk-muted bg-transparent',
}

export function StatusWordChip({ word, className }: { word: StatusWord; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-mk-line/60 px-2.5 py-0.5 text-sm text-mk-text', className)}>
      <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', DOT[word])} />
      {word === "Couldn't do it" ? 'Couldn’t do it' : word}
    </span>
  )
}
