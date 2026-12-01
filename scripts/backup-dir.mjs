// Prints where the nightly backup goes (scripts/paths.mjs backupDirFor), for backup-data.sh.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { backupDirFor, readAiPolicy, supportDir } from './paths.mjs'

const support = supportDir()
const icloud = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
const { folder } = backupDirFor({ support, policy: await readAiPolicy(support), icloudExists: fs.existsSync(icloud) })
process.stdout.write(`${folder}\n`)
