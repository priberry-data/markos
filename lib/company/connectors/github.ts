// GitHub read (Slice 6b-3, D80): MarkOS's own code reads a repo's counts through outside-fetch
// (GET only, api.github.com only). A seat sees numbers and code-checked fields only: counts, the
// default branch's check results and the latest release tag when it looks like a tag. Issue
// titles are kept for you alone (Engineering's room, labelled "from GitHub"); no seat reads them.
import { outsideGet } from '../outside-fetch'

export interface GithubNumbers {
  open_issues: number
  open_prs: number
  issues_opened_7d: number
  issues_closed_7d: number
  prs_merged_7d: number
  /** Null when the default branch's checks couldn't be read (never "0 failed", review 6b). */
  checks: { passed: number; failed: number; other: number } | null
  latest_release: string | null
}

/** The raw answers githubNumbers works from (recorded fixtures in tests). */
export interface GithubResponses {
  openIssues: { total_count: number }
  openPrs: { total_count: number }
  opened7d: { total_count: number }
  closed7d: { total_count: number }
  merged7d: { total_count: number }
  checkRuns: { check_runs?: Array<{ status?: string; conclusion?: string | null }> } | null
  release: { tag_name?: unknown } | null
}

const RELEASE_TAG = /^[\w.-]{1,40}$/
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)

/** The numbers, pure. A release tag that isn't a plain tag is dropped (it is outside text). */
export function githubNumbers(r: GithubResponses): GithubNumbers {
  const runs = Array.isArray(r.checkRuns?.check_runs) ? r.checkRuns.check_runs : []
  const done = runs.filter(c => c.status === 'completed')
  const tag = typeof r.release?.tag_name === 'string' && RELEASE_TAG.test(r.release.tag_name) ? r.release.tag_name : null
  return {
    open_issues: count(r.openIssues.total_count),
    open_prs: count(r.openPrs.total_count),
    issues_opened_7d: count(r.opened7d.total_count),
    issues_closed_7d: count(r.closed7d.total_count),
    prs_merged_7d: count(r.merged7d.total_count),
    checks: !r.checkRuns || !Array.isArray(r.checkRuns.check_runs) ? null : {
      passed: done.filter(c => c.conclusion === 'success' || c.conclusion === 'neutral' || c.conclusion === 'skipped').length,
      failed: done.filter(c => c.conclusion === 'failure' || c.conclusion === 'timed_out' || c.conclusion === 'cancelled' || c.conclusion === 'action_required').length,
      other: runs.length - done.filter(c => ['success', 'neutral', 'skipped', 'failure', 'timed_out', 'cancelled', 'action_required'].includes(String(c.conclusion))).length,
    },
    latest_release: tag,
  }
}

/** Issue titles for your eyes only: one line each, cut, never more than 10. */
export function issueTitles(items: Array<{ title?: unknown; pull_request?: unknown }>): string[] {
  return items.filter(i => !i.pull_request && typeof i.title === 'string')
    .map(i => String(i.title).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160)).filter(Boolean).slice(0, 10)
}

const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/

/** Reads one repo. `token` is optional for a public repo. Throws OutsideError with code's words. */
export async function readGithub(repo: string, token: string | null, now: number): Promise<{ numbers: GithubNumbers; titles: string[] }> {
  if (!REPO.test(repo)) throw new Error('That isn’t an owner/name repo.')
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'MarkOS' }
  if (token) headers.Authorization = `Bearer ${token}`
  const get = <T>(path: string) => outsideGet<T>({ service: 'github', path, headers }).then(r => r.body)
  const since = new Date(now - 7 * 86_400_000).toISOString().slice(0, 10)
  const q = (s: string) => `/search/issues?per_page=1&q=${encodeURIComponent(`repo:${repo} ${s}`)}`
  const info = await get<{ default_branch?: string }>(`/repos/${repo}`)
  const branch = typeof info.default_branch === 'string' && /^[\w./-]{1,100}$/.test(info.default_branch) ? info.default_branch : null
  const [openIssues, openPrs, opened7d, closed7d, merged7d, checkRuns, release, issues] = await Promise.all([
    get<{ total_count: number }>(q('is:issue is:open')),
    get<{ total_count: number }>(q('is:pr is:open')),
    get<{ total_count: number }>(q(`is:issue created:>=${since}`)),
    get<{ total_count: number }>(q(`is:issue closed:>=${since}`)),
    get<{ total_count: number }>(q(`is:pr merged:>=${since}`)),
    branch ? get<GithubResponses['checkRuns']>(`/repos/${repo}/commits/${encodeURIComponent(branch)}/check-runs?per_page=100`).catch(() => null) : Promise.resolve(null),
    // No release yet is a 404: no tag.
    get<GithubResponses['release']>(`/repos/${repo}/releases/latest`).catch(() => null),
    get<Array<{ title?: unknown; pull_request?: unknown }>>(`/repos/${repo}/issues?state=open&per_page=20`).catch(() => []),
  ])
  return { numbers: githubNumbers({ openIssues, openPrs, opened7d, closed7d, merged7d, checkRuns, release }), titles: issueTitles(Array.isArray(issues) ? issues : []) }
}
