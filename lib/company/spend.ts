// Which AI calls MarkOS can price (gap J). lib/llm records $0 for a model it has no price
// for, and an AI that reports $0 for itself looks the same, so a dollar cap can't see them.
// Such a call is "price unknown": it still counts against the attempt and minute caps, and
// every place that shows spend says "price unknown" instead of $0.
import { compatConnection } from '@/lib/llm/connection'
import type { ModelRef } from '@/lib/llm/types'
import { isNearbyUrl } from '@/lib/llm/presets'
import { hasPrice } from '@/lib/llm/pricing'
import { whereItRuns } from './local'
import type { SpendSummary } from './spend-label'

export { spendLabel, type SpendSummary } from './spend-label'

/** The fields of an llm_calls row this needs. */
export interface PricedRow {
  provider: string
  model: string
  cost_usd: number | string | null
  status?: string | null
}

/** An OpenAI-compatible AI on this computer or the local network: no bill, so $0 is its price. */
function compatIsNearby(): boolean {
  try {
    const c = compatConnection()
    return !!c && isNearbyUrl(c.baseUrl)
  } catch {
    return false
  }
}

/** OpenRouter: it reports what each call cost (openai-compat records it), so it has a price. */
function compatIsOpenRouter(): boolean {
  try {
    const c = compatConnection()
    if (!c) return false
    return c.preset === 'openrouter' || /(^|\.)openrouter\.ai$/i.test(new URL(c.baseUrl).hostname)
  } catch {
    return false
  }
}

/** An AI on this computer or the local network: limited by minutes, not dollars (lib/company/local.ts). */
export function isLocalModel(ref: (Pick<ModelRef, 'provider'> & { model?: string | null }) | null): boolean {
  if (!ref) return false
  const where = whereItRuns(ref)
  return where === 'here' || where === 'network'
}

/** Whether MarkOS can't price this model (and so can't hold it to a dollar cap). */
export function modelPriceUnknown(ref: Pick<ModelRef, 'provider' | 'model'> | null): boolean {
  if (!ref) return false // the default is Claude Code, which reports its own cost
  // Claude Code reports its own (API-equivalent) cost.
  if (ref.provider === 'claude-code') return false
  // Ollama on this computer or the local network costs nothing; a remote Ollama, or one of
  // Ollama's cloud models, may bill somewhere MarkOS can't see.
  if (ref.provider === 'ollama') return !isLocalModel(ref)
  if (ref.provider === 'openai-compat' && compatIsNearby()) return false
  // OpenRouter tells MarkOS each call's cost, so the dollar cap counts it.
  if (ref.provider === 'openai-compat' && compatIsOpenRouter()) return false
  return !hasPrice(ref.model)
}

/**
 * A call that answered at $0 on a model MarkOS has no price for. A failed attempt bills nothing.
 * An OpenRouter call at $0 is one too: OpenRouter didn't say what it cost (or the model is free).
 */
export function priceUnknown(row: PricedRow): boolean {
  if (row.status && row.status !== 'ok') return false
  if (Number(row.cost_usd ?? 0) > 0) return false
  if (row.provider === 'openai-compat' && compatIsOpenRouter()) return !hasPrice(row.model)
  return modelPriceUnknown({ provider: row.provider as ModelRef['provider'], model: row.model })
}

/**
 * A row (or a model) on an AI key that bills per call (Slice 4a-7, F3): the Anthropic API, Gemini,
 * and an OpenAI-compatible server that is neither on this computer nor on the local network
 * (OpenRouter included). Never Claude Code: its cost is an API-equivalent value, not a bill.
 */
export function billsPerCall(row: { provider: string; model?: string | null }): boolean {
  if (row.provider === 'claude-code') return false
  return whereItRuns({ provider: row.provider as ModelRef['provider'], model: row.model ?? null }) === 'billed'
}

/** The billed cap when Settings has none (Decision 4). */
export const DEFAULT_BILLED_USD = 5

/**
 * The night's billed cap from Settings. Blank (null, or an empty field) is the $5 default, never
 * $0. A value that can't be read (not a number, below 0, over 500) is $0, so nothing is billed.
 */
export function billedCapFrom(raw: unknown): number {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return DEFAULT_BILLED_USD
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 && n <= 500 ? n : 0
}

/** Dollars billed per call, from llm_calls rows. */
export function billedUsd(rows: PricedRow[] | null | undefined): number {
  return (rows ?? []).reduce((n, r) => n + (billsPerCall(r) ? Number(r.cost_usd ?? 0) : 0), 0)
}

/** Dollars of the priced calls, and how many calls had no known price. */
export function summariseSpend(rows: PricedRow[] | null | undefined): SpendSummary {
  let usd = 0
  let unknownCalls = 0
  for (const r of rows ?? []) {
    if (priceUnknown(r)) unknownCalls++
    else usd += Number(r.cost_usd ?? 0)
  }
  return { usd, unknownCalls }
}
