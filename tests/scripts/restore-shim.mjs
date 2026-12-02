#!/usr/bin/env node
// Stand-ins for `docker` and `supabase`, for tests/scripts/restore-docker.test.ts only (Slice 6a-0,
// D58b). They let the real scripts/restore-data.sh run on a CI runner with no Docker: every
// `docker exec <container> psql|pg_dump …` runs against a SCRATCH database in the test cluster
// (SHIM_DB_URL), and `supabase db reset` rebuilds that scratch database from the migrations, as
// the Supabase CLI does. Neither the test database's own data nor the live install is reachable:
// the test passes only a 563xx port and a database named markos_restore_scratch.
//
//   node restore-shim.mjs docker exec [-i] <container> psql [-U u] [-d db] [-tAq] [-c sql] …
//   node restore-shim.mjs docker exec [-i] <container> pg_dump [--exclude-table=public.t] …
//   node restore-shim.mjs supabase db reset | supabase status -o env
//
// Every command is appended to SHIM_LOG; every script psql reads on stdin is saved beside it.
import fs from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'

const [tool, ...args] = process.argv.slice(2)
const url = process.env.SHIM_DB_URL ?? ''
const logFile = process.env.SHIM_LOG ?? ''
const u = new URL(url)
if (!/^563\d\d$/.test(u.port) || u.pathname !== '/markos_restore_scratch') {
  console.error('restore-shim: refusing, not the scratch test database')
  process.exit(2)
}
const log = (line) => fs.appendFileSync(logFile, line + '\n')
const client = (db = url) => postgres(db, { max: 1, onnotice: () => {} })

async function readStdin() {
  const chunks = []
  for await (const c of process.stdin) chunks.push(c)
  return Buffer.concat(chunks).toString('utf8')
}

/** psql's script mode with ON_ERROR_STOP and --single-transaction: COPY blocks streamed, the rest run as written. */
async function runScript(text) {
  const sql = client()
  const conn = await sql.reserve()
  let code = 0
  try {
    await conn.unsafe('begin')
    const lines = text.split('\n')
    let buf = []
    const flush = async () => {
      const body = buf.join('\n').trim()
      buf = []
      if (body) await conn.unsafe(body).simple()
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/^COPY .* FROM stdin;$/.test(line)) {
        await flush()
        const w = await conn.unsafe(line.slice(0, -1)).writable()
        while (lines[++i] !== '\\.') {
          if (i >= lines.length) throw new Error('script ended inside COPY')
          w.write(lines[i] + '\n')
        }
        await new Promise((resolve, reject) => { w.once('finish', resolve); w.once('error', reject); w.end() })
      } else if (line.startsWith('\\')) {
        continue // psql meta-commands (\restrict, \unrestrict): nothing to run
      } else {
        buf.push(line)
      }
    }
    await flush()
    await conn.unsafe('commit')
  } catch (err) {
    await conn.unsafe('rollback').catch(() => {})
    console.error(`psql:<stdin>: ERROR:  ${err.message}`)
    code = 3
  } finally {
    conn.release()
    await sql.end()
  }
  return code
}

async function psql(rest) {
  const c = rest.indexOf('-c')
  if (c >= 0) {
    log(`psql -c ${rest[c + 1]}`)
    const sql = client()
    try {
      const rows = await sql.unsafe(rest[c + 1]).values()
      for (const r of rows) console.log(r.map((v) => (v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))).join('|'))
      return 0
    } catch (err) {
      console.error(`ERROR:  ${err.message}`)
      return 1
    } finally { await sql.end() }
  }
  const text = await readStdin()
  const n = fs.readdirSync(path.dirname(logFile)).filter((f) => f.startsWith('script-')).length + 1
  fs.writeFileSync(path.join(path.dirname(logFile), `script-${n}.sql`), text)
  log(`psql <script-${n}.sql> ${rest.join(' ')}`)
  return runScript(text)
}

async function pgDump(rest) {
  log(`pg_dump ${rest.join(' ')}`)
  const excluded = rest.filter((a) => a.startsWith('--exclude-table=public.')).map((a) => a.slice('--exclude-table=public.'.length))
  const sql = client()
  try {
    const out = ['--\n-- PostgreSQL database dump (restore-shim)\n--\n\n',
      "SET statement_timeout = 0;\nSET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\n",
      "SELECT pg_catalog.set_config('search_path', '', false);\nSET check_function_bodies = false;\nSET client_min_messages = warning;\nSET row_security = off;\n\n"]
    const tables = await sql`select tablename from pg_tables where schemaname = 'public' order by tablename`
    for (const { tablename } of tables) {
      if (excluded.includes(tablename)) continue
      const cols = (await sql`select column_name from information_schema.columns where table_schema = 'public'
        and table_name = ${tablename} and is_generated = 'NEVER' order by ordinal_position`).map((c) => `"${c.column_name}"`).join(', ')
      out.push(`COPY public."${tablename}" (${cols}) FROM stdin;\n`)
      const chunks = []
      for await (const chunk of await sql.unsafe(`COPY public."${tablename}" (${cols}) TO STDOUT`).readable()) chunks.push(chunk)
      out.push(Buffer.concat(chunks).toString('utf8'), '\\.\n\n')
    }
    process.stdout.write(out.join(''))
    return 0
  } finally { await sql.end() }
}

/** `supabase db reset`: the scratch database dropped, made again, and every migration applied in order. */
async function reset() {
  log('supabase db reset')
  const admin = client(Object.assign(new URL(url), { pathname: '/postgres' }).toString())
  try {
    await admin.unsafe('drop database if exists markos_restore_scratch with (force)')
    await admin.unsafe('create database markos_restore_scratch')
  } finally { await admin.end() }
  const sql = client()
  try {
    // The roles are the cluster's (native-db.mjs migrate makes them); grants are per database.
    await sql.unsafe(`grant usage on schema public to service_role;
      alter default privileges for role postgres in schema public grant all on tables to service_role;
      alter default privileges for role postgres in schema public grant all on sequences to service_role;
      alter default privileges for role postgres in schema public grant all on functions to service_role;`)
    const dir = process.env.SHIM_MIGRATIONS
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      await sql.begin((tx) => tx.unsafe(fs.readFileSync(path.join(dir, f), 'utf8')))
    }
    return 0
  } catch (err) {
    console.error(`reset failed: ${err.message}`)
    return 1
  } finally { await sql.end() }
}

let code = 1
if (tool === 'docker' && args[0] === 'exec') {
  const rest = args.slice(1).filter((a) => a !== '-i')
  const [, prog, ...progArgs] = rest // rest[0] is the container name
  if (prog === 'psql') code = await psql(progArgs)
  else if (prog === 'pg_dump') code = await pgDump(progArgs)
  else { log(`docker exec ${prog} (not stood in for)`); console.error(`restore-shim: no stand-in for ${prog}`) }
} else if (tool === 'supabase' && args[0] === 'db' && args[1] === 'reset') {
  code = await reset()
} else if (tool === 'supabase' && args[0] === 'status') {
  log('supabase status')
  code = 0 // prints no keys, so own_keys reports it couldn't write them and changes nothing
} else {
  log(`${tool} ${args.join(' ')} (not stood in for)`)
  console.error(`restore-shim: no stand-in for ${tool} ${args.join(' ')}`)
}
process.exit(code)
