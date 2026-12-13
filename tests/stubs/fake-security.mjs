#!/usr/bin/env node
// A stand-in for /usr/bin/security (review 7b sign-in), for the tests only: MARKOS_SECURITY_BIN names
// it (lib/engineer/sign-in.ts refuses that outside the tests). It never touches a Keychain. It records
// its argv into argv.json beside itself, then prints store.json beside itself (the FAKE sign-in
// record a test planted) as `security … -w` prints an item's secret; exit.txt beside it, when there,
// is the exit code it ends with instead (44: no such item, as the real one says).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
fs.writeFileSync(path.join(here, 'argv.json'), JSON.stringify(process.argv.slice(2)))
const exitFile = path.join(here, 'exit.txt')
if (fs.existsSync(exitFile)) process.exit(Number(fs.readFileSync(exitFile, 'utf8').trim()) || 1)
const store = path.join(here, 'store.json')
if (!fs.existsSync(store)) process.exit(44)
process.stdout.write(fs.readFileSync(store, 'utf8') + '\n')
