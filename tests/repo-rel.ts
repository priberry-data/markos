import { relative, sep } from 'node:path'

/** A relative path with forward slashes, whatever the system (Windows gives back slashes). */
export const toPosix = (p: string, from: string = sep) => p.split(from).join('/')

/** `p` relative to the repo, with forward slashes, for comparing with 'lib/llm/' and the like. */
export const repoRel = (repo: string, p: string) => toPosix(relative(repo, p))
