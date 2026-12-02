// The Support inbox's providers (Slice 6b-2), in a plain module the Settings form can import.
export const IMAP_PROVIDERS = {
  gmail: { name: 'Gmail', host: 'imap.gmail.com', help: 'Turn on 2-Step Verification, then make an app password in your Google Account under Security.' },
  icloud: { name: 'iCloud', host: 'imap.mail.me.com', help: 'Make an app-specific password at account.apple.com under Sign-In and Security.' },
  fastmail: { name: 'Fastmail', host: 'imap.fastmail.com', help: 'Make an app password in Fastmail under Settings → Privacy & Security.' },
  other: { name: 'Other', host: '', help: 'Use your mail provider’s IMAP server name and an app password if it offers one.' },
} as const
export type ImapProvider = keyof typeof IMAP_PROVIDERS
