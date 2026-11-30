import { cn } from '@/lib/utils'

// A setting's state: a dot plus a plain word, never colour alone.
export function State({ on, children, className }: { on: boolean; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-sm text-mk-text', className)}>
      <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', on ? 'bg-mk-ok' : 'border border-mk-muted')} />
      {children}
    </span>
  )
}
