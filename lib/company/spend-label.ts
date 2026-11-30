// How MarkOS writes a spend figure. Pure, so pages, reports and the night log all say it the
// same way. A call whose price MarkOS can't compute is "price unknown", never $0.

export interface SpendSummary {
  /** API-equivalent dollars of the calls MarkOS could price. */
  usd: number
  /** Calls that answered but whose price MarkOS can't compute (not counted in `usd`). */
  unknownCalls: number
}

const calls = (n: number) => `${n} call${n === 1 ? '' : 's'}`

/** "$0.42", "price unknown (3 calls)" or "$0.42 + 3 calls with price unknown". */
export function spendLabel(s: SpendSummary, digits = 2): string {
  if (!s.unknownCalls) return `$${s.usd.toFixed(digits)}`
  if (s.usd <= 0) return `price unknown (${calls(s.unknownCalls)})`
  return `$${s.usd.toFixed(digits)} + ${calls(s.unknownCalls)} with price unknown`
}
