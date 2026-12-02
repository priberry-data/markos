// The Support inbox's error words (Slice 6b-2): code's own, never the server's or the library's.
// Apart from ./imap.ts so the banner and Settings can read them without loading imapflow.

/** What a read says when it fails: code's words only, never the server's or the library's. */
export const INBOX_ERRORS = {
  refused: 'The mail server refused the sign-in. Check the app password in Settings.',
  certificate: 'MarkOS couldn’t check the mail server’s certificate, so it didn’t connect.',
  timeout: 'The mail server didn’t answer within 30 seconds.',
  unreachable: 'MarkOS couldn’t reach the mail server.',
  other: 'MarkOS couldn’t read the inbox.',
  notConnected: 'The Support inbox isn’t connected.',
} as const
