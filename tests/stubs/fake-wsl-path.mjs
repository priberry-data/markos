// The stand-in wsl.exe's (fake-wsl.mjs) Linux name for a folder -> the host folder name it keeps
// it under, shared with the tests (tests/helpers/fake-wsl.ts). Linux allows " < > | ? * : in a
// name; Windows doesn't, so on Windows each becomes %XX (its code in hex) in the host folder's
// name. The argv MarkOS sends still carries the real characters (review 7b-4, W3). Elsewhere a name
// is kept as it is. A Linux name that already holds such a %XX reads back as the character.
const ILLEGAL = /["<>|?*:]/g
const CODED = /%(22|3C|3E|7C|3F|2A|3A)/g
export const hostSegment = (s, platform = process.platform) =>
  platform === 'win32' ? s.replace(ILLEGAL, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`) : s
export const linuxSegment = (s, platform = process.platform) =>
  platform === 'win32' ? s.replace(CODED, (_, h) => String.fromCharCode(parseInt(h, 16))) : s
