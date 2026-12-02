import tls from 'node:tls'
import type { AddressInfo } from 'node:net'
import { makeTestCert } from './test-cert'

// A scripted IMAP server for the Support inbox tests (Slice 6b-2, D76). node:tls on 127.0.0.1 and
// an ephemeral port, with a certificate made when the test starts. It records every command line
// (the LOGIN password replaced), tracks each message's flags, and answers only what MarkOS's
// read-only client needs. Anything that would change the mailbox is recorded and obeyed, so a
// test can see it happened. Lines end in CRLF, as the protocol says, on every OS.

export interface ScriptedMessage { uid: number; raw: string; flags?: string[]; /** When the server received it (INTERNALDATE); now by default. */ internalDate?: Date; /** The server sends no BODY[] for it, even when asked. */ noBody?: boolean }

/** An IMAP date-time: "17-Jul-1996 02:44:25 +0000". */
const imapDate = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  return `${p(d.getUTCDate())}-${mon}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`
}

export interface ImapServer {
  port: number
  ca: string
  commands: string[]
  /** Flags per UID, as the server holds them now. */
  flags(uid: number): string[]
  /** Commands that would change the mailbox, or fetches of BODY[ without PEEK. */
  changes: string[]
  /** How many connections were opened. */
  connections: number
  setUidValidity(n: number): void
  setMessages(m: ScriptedMessage[]): void
  close(): Promise<void>
}

const CHANGING = /^(SELECT|STORE|UID STORE|COPY|UID COPY|MOVE|UID MOVE|EXPUNGE|UID EXPUNGE|APPEND|CREATE|DELETE|RENAME|SUBSCRIBE|UNSUBSCRIBE)\b/i

/** Tokens of a command's arguments: atoms, quoted strings and parenthesised lists kept whole. */
function tokens(s: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < s.length) {
    if (s[i] === ' ') { i++; continue }
    if (s[i] === '"') {
      let j = i + 1
      let v = ''
      while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; v += s[j]; j++ }
      out.push(v)
      i = j + 1
    } else if (s[i] === '(') {
      let depth = 0
      let j = i
      for (; j < s.length; j++) { if (s[j] === '(') depth++; if (s[j] === ')' && --depth === 0) break }
      out.push(s.slice(i, j + 1))
      i = j + 1
    } else {
      let j = i
      while (j < s.length && s[j] !== ' ') j++
      out.push(s.slice(i, j))
      i = j
    }
  }
  return out
}

/** The UIDs a sequence set names ("1:*", "4,5,9", "3:5"), against the UIDs there are. */
function uidSet(set: string, all: number[]): number[] {
  const max = Math.max(0, ...all)
  const out = new Set<number>()
  for (const part of set.split(',')) {
    const [a, b] = part.split(':')
    const lo = a === '*' ? max : Number(a)
    const hi = b === undefined ? lo : b === '*' ? max : Number(b)
    const [from, to] = lo <= hi ? [lo, hi] : [hi, lo]
    const hits = all.filter(u => u >= from && u <= to)
    // "n:*" with n past the last UID still names the last message (RFC 3501 6.4.8).
    if (!hits.length && b === '*' && all.length) out.add(max)
    for (const u of hits) out.add(u)
  }
  return [...out].sort((x, y) => x - y)
}

export async function startImapServer(opts: { user: string; pass: string; messages: ScriptedMessage[]; uidValidity?: number }): Promise<ImapServer> {
  const { key, cert } = makeTestCert()
  let messages = opts.messages.map(m => ({ ...m, flags: [...(m.flags ?? [])] }))
  let uidValidity = opts.uidValidity ?? 42
  const commands: string[] = []
  const changes: string[] = []
  let connections = 0

  const server = tls.createServer({ key, cert }, socket => {
    connections++
    socket.setNoDelay(true)
    let authed = false
    let buf = Buffer.alloc(0)
    let pending: { line: string; need: number } | null = null
    const send = (s: string | Buffer) => { if (!socket.destroyed) socket.write(s) }
    send('* OK [CAPABILITY IMAP4rev1] MarkOS scripted server ready\r\n')

    const handle = (line: string) => {
      const sp = line.indexOf(' ')
      const tag = line.slice(0, sp)
      const rest = line.slice(sp + 1)
      const [first, ...args] = tokens(rest)
      let cmd = (first ?? '').toUpperCase()
      let params = args
      if (cmd === 'UID') { cmd = `UID ${(args[0] ?? '').toUpperCase()}`; params = args.slice(1) }
      commands.push(cmd === 'LOGIN' ? `${tag} LOGIN ${params[0]} <password>` : line)
      if (CHANGING.test(cmd)) changes.push(line)
      const ok = (text = 'done') => send(`${tag} OK ${text}\r\n`)
      switch (cmd) {
        case 'CAPABILITY': send('* CAPABILITY IMAP4rev1\r\n'); return ok()
        case 'NOOP': return ok()
        case 'LOGIN':
          if (params[0] === opts.user && params[1] === opts.pass) { authed = true; return ok('[CAPABILITY IMAP4rev1] signed in') }
          return send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`)
        case 'LOGOUT': send('* BYE logging out\r\n'); ok(); socket.end(); return
        default: break
      }
      if (!authed) return send(`${tag} BAD sign in first\r\n`)
      const uids = messages.map(m => m.uid)
      switch (cmd) {
        case 'LIST': send('* LIST (\\HasNoChildren) "/" INBOX\r\n'); return ok()
        case 'LSUB': send('* LSUB () "/" INBOX\r\n'); return ok()
        case 'EXAMINE':
        case 'SELECT':
          send(`* ${messages.length} EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n`)
          send(`* OK [UIDVALIDITY ${uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${Math.max(0, ...uids) + 1}] next\r\n`)
          return ok(cmd === 'EXAMINE' ? '[READ-ONLY] EXAMINE done' : '[READ-WRITE] SELECT done')
        case 'UID SEARCH':
          send(`* SEARCH${uids.length ? ` ${uids.join(' ')}` : ''}\r\n`)
          return ok()
        case 'UID FETCH': {
          const items = params.slice(1).join(' ').toUpperCase()
          const peek = /BODY\.PEEK\[\](?:<(\d+)\.(\d+)>)?/.exec(items)
          if (/BODY\[/.test(items)) changes.push(line)
          for (const u of uidSet(params[0] ?? '', uids)) {
            const i = messages.findIndex(m => m.uid === u)
            const m = messages[i]
            const parts = [`UID ${u}`]
            const raw = Buffer.from(m.raw.replace(/\r?\n/g, '\r\n'), 'utf8')
            if (/RFC822\.SIZE/.test(items)) parts.push(`RFC822.SIZE ${raw.length}`)
            if (/FLAGS/.test(items)) parts.push(`FLAGS (${m.flags.join(' ')})`)
            if (/INTERNALDATE/.test(items)) parts.push(`INTERNALDATE "${imapDate(m.internalDate ?? new Date())}"`)
            if (/BODY\[\]/.test(items) && !peek) { if (!m.flags.includes('\\Seen')) m.flags.push('\\Seen') }
            if ((peek || /BODY\[\]/.test(items)) && !m.noBody) {
              const start = peek?.[1] ? Number(peek[1]) : 0
              const body = peek?.[2] ? raw.subarray(start, start + Number(peek[2])) : raw
              send(`* ${i + 1} FETCH (${parts.join(' ')} BODY[]${peek?.[1] ? `<${start}>` : ''} {${body.length}}\r\n`)
              send(body)
              send(')\r\n')
            } else {
              send(`* ${i + 1} FETCH (${parts.join(' ')})\r\n`)
            }
          }
          return ok()
        }
        case 'STORE':
        case 'UID STORE': {
          if (/\\Seen/i.test(line)) for (const u of uidSet(params[0] ?? '', uids)) { const m = messages.find(x => x.uid === u)!; if (!m.flags.includes('\\Seen')) m.flags.push('\\Seen') }
          return ok()
        }
        case 'EXPUNGE':
        case 'UID EXPUNGE': messages = []; return ok()
        default: return send(`${tag} BAD not in the script\r\n`)
      }
    }

    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (pending) {
          if (buf.length < pending.need) return
          pending.line += buf.subarray(0, pending.need).toString('utf8')
          buf = buf.subarray(pending.need)
          pending.need = 0
        }
        const at = buf.indexOf('\r\n')
        if (at < 0) return
        const part = buf.subarray(0, at).toString('utf8')
        buf = buf.subarray(at + 2)
        const line = (pending?.line ?? '') + part
        const lit = /\{(\d+)(\+?)\}$/.exec(part)
        if (lit) {
          pending = { line: line.replace(/\{\d+\+?\}$/, ''), need: Number(lit[1]) }
          if (!lit[2]) send('+ go ahead\r\n')
          continue
        }
        pending = null
        handle(line)
      }
    })
    socket.on('error', () => undefined)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    ca: cert,
    commands,
    changes,
    get connections() { return connections },
    flags: uid => [...(messages.find(m => m.uid === uid)?.flags ?? [])],
    setUidValidity: n => { uidValidity = n },
    setMessages: m => { messages = m.map(x => ({ ...x, flags: [...(x.flags ?? [])] })) },
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}
