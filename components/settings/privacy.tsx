import type { SettingsView } from '@/lib/ui/settings-view'
import { KEEP_LOCAL_BACKUPS, KEEP_LOCAL_LINE, KEEP_LOCAL_READER } from '@/lib/ui/settings'

// What leaves this computer, and the switches for it. The README's Privacy section has the full list.
export function Privacy({ reader, mac, keepLocal }: SettingsView['privacy']) {
  const item = 'text-mk-body'
  const lead = 'font-medium text-mk-text'
  // Read from this computer's settings file (Slice 4a-1), not only the environment.
  const local = keepLocal?.on === true
  return (
    <ul className="list-disc space-y-3 pl-5">
      {local && <li className={item}><span className={lead}>Keep everything on this computer is on.</span> {KEEP_LOCAL_LINE}{mac ? ` ${KEEP_LOCAL_BACKUPS}` : ''}</li>}
      <li className={item}><span className={lead}>Your AI.</span> Prompts go to the AI you picked under Your AI, and web searches to the AI that searches. A model on this computer keeps prompts here, but if Claude Code or an API key is also set up, searches go there.</li>
      <li className={item}>
        <span className={lead}>Reading your product’s site.</span>{' '}
        {local ? KEEP_LOCAL_READER : <>
          {reader.firecrawl ? 'Firecrawl reads it (FIRECRAWL_API_KEY is set), so the address goes to Firecrawl. ' : reader.jina ? '' : 'This computer reads the page itself, as the nightly page checks do. '}
          {reader.jina
            ? 'The r.jina.ai page reader is on (MARKOS_JINA_READER=1): when Firecrawl isn’t set up or fails, the address goes to r.jina.ai. Remove that line from .env.local and restart MarkOS to turn it off.'
            : 'The r.jina.ai page reader is off. To use it when Firecrawl isn’t set up or fails, add MARKOS_JINA_READER=1 to .env.local and restart MarkOS.'}
        </>}
      </li>
      {mac && !local && <li className={item}><span className={lead}>Backups.</span> On a Mac with iCloud Drive on, the nightly backup goes to iCloud Drive. Backups shows where yours go.</li>}
      <li className={item}><span className={lead}>Dictation.</span> The mic uses your browser’s speech recognition; Chrome may send the audio to Google to turn it into text. Typing sends nothing.</li>
      <li className={item}><span className={lead}>Only after you say so.</span> Emails go out through Resend when you press Send, and the morning brief to your own address, if you turn it on: its text goes through Resend. Posts go to X or LinkedIn at their time once you’ve approved them.</li>
      <li className={item}><span className={lead}>No usage data.</span> MarkOS sends none, and turns off Next.js’s own usage reporting when it builds and starts.</li>
    </ul>
  )
}
