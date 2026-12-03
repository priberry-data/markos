// The views that live under one seat on Team, as tabs: /team/<seat>/<view>.
// Pure data, shared by the seat layout, the route map and every link the engine writes.

export interface SeatView {
  /** The path segment under /team/<seat>/. */
  view: string
  label: string
  /** Shown as a tab only when the active product uses it (the page itself always answers). */
  when?: 'press' | 'ads' | 'fundraising'
}

export const SEAT_VIEWS: Record<string, SeatView[]> = {
  cmo: [
    { view: 'research', label: 'Research' },
    { view: 'strategy', label: 'Strategy' },
    { view: 'content', label: 'Content' },
    { view: 'creative', label: 'Images' },
    { view: 'search', label: 'Search and AI answers' },
    { view: 'distribution', label: 'Communities and creators' },
    { view: 'weekly', label: 'Weekly review' },
    { view: 'pr', label: 'Press & launch', when: 'press' },
    { view: 'ads', label: 'Ads', when: 'ads' },
  ],
  cfo: [{ view: 'fundraising', label: 'Fundraising', when: 'fundraising' }],
  sales: [{ view: 'pipeline', label: 'Pipeline' }],
  cx: [{ view: 'customers', label: 'Customers' }],
  // 7a-1 (D86): Quality checks retired; its live pages are Engineering's tab.
  cto: [{ view: 'live-pages', label: 'Live pages' }],
}

export function seatViewHref(seat: string, view?: string): string {
  return view ? `/team/${seat}/${view}` : `/team/${seat}`
}

/** The tabs for one seat: its desk first, then the views the active product uses. */
export function seatTabs(seat: string, uses: Partial<Record<NonNullable<SeatView['when']>, boolean>>) {
  const views = (SEAT_VIEWS[seat] ?? []).filter(v => !v.when || uses[v.when])
  return [{ href: seatViewHref(seat), label: 'Desk' }, ...views.map(v => ({ href: seatViewHref(seat, v.view), label: v.label }))]
}
