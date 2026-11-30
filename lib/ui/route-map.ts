// Where every old page went (lib/ui/route-map.json), and where each view lives now.
// Pure: proxy.ts, the engine's link writers and the tests all import it.
import map from './route-map.json'
import { seatViewHref } from './seat-views'

export type RouteKind = 'redirect' | 'moved' | 'kept'
export interface RouteEntry { path: string; kind: RouteKind; to?: string; now?: string; note?: string }

export const ROUTES = map.pages as RouteEntry[]

const SEGMENT = '[^/]+'
function pattern(path: string): RegExp {
  const src = path.split('/').map(s => (s.startsWith(':') ? `(?<${s.slice(1)}>${SEGMENT})` : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')
  return new RegExp(`^${src}$`)
}
const REDIRECTS = ROUTES.filter(r => r.kind === 'redirect').map(r => ({ re: pattern(r.path), to: r.to! }))

/**
 * The new address for an old page, with the query kept, or null when the path is current.
 * Exact paths only: /products/new and /api/... never match. Targets are never sources, so
 * one hop always lands on a real page.
 */
export function redirectFor(pathname: string, search = ''): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  for (const { re, to } of REDIRECTS) {
    const m = re.exec(path)
    if (!m) continue
    const target = to.replace(/:([a-z]+)/g, (_, name: string) => m.groups?.[name] ?? '')
    const q = search && search !== '?' ? (search.startsWith('?') ? search : `?${search}`) : ''
    return `${target}${q}`
  }
  return null
}

/** Every place the app links to, by name. Links are written through this, never as old paths. */
export const VIEWS = {
  today: '/',
  asks: '/asks',
  whatHappened: '/what-happened',
  drafts: '/review',
  team: '/team',
  teamMore: '/team/more',
  settings: '/settings',
  goals: '/settings/goals',
  settingsProduct: '/settings/product',
  products: '/products',
  newProduct: '/products/new',
  room: '/room',
  meetings: '/meetings',
  research: seatViewHref('cmo', 'research'),
  strategy: seatViewHref('cmo', 'strategy'),
  content: seatViewHref('cmo', 'content'),
  creative: seatViewHref('cmo', 'creative'),
  search: seatViewHref('cmo', 'search'),
  distribution: seatViewHref('cmo', 'distribution'),
  press: seatViewHref('cmo', 'pr'),
  ads: seatViewHref('cmo', 'ads'),
  weekly: seatViewHref('cmo', 'weekly'),
  fundraising: seatViewHref('cfo', 'fundraising'),
  pipeline: seatViewHref('sales', 'pipeline'),
  customers: seatViewHref('cx', 'customers'),
  quality: seatViewHref('qa', 'quality'),
} as const

export type ViewKey = keyof typeof VIEWS

export function hrefFor(view: ViewKey, query?: Record<string, string | undefined>): string {
  const q = query ? new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1]))).toString() : ''
  return q ? `${VIEWS[view]}?${q}` : VIEWS[view]
}

/** A product's edit page (linked from Settings > Your product and the product list). */
export function productEditHref(id: string): string {
  return `/products/${id}/edit`
}

export function askHref(id: string): string {
  return `/asks/${id}`
}

/** One night's page in What happened; `#brief` opens its full morning brief. */
export function nightHref(id: string, hash?: 'brief'): string {
  return `${VIEWS.whatHappened}/${id}${hash ? `#${hash}` : ''}`
}
