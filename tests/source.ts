// The one way tests read a text file: Windows checks out with \r\n (CI on
// windows-latest), so every read gives back \n line endings.
import { readFileSync } from 'node:fs'

export const readSource = (p: string | URL): string => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
