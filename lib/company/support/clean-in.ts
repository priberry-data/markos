// What arrives for Support, made plain before any AI sees it (Slice 6b-1, D75). Code only.
//   - HTML becomes the text a person would see in a mail app: parsed by parse5 (the HTML
//     standard's parser, as a browser with scripts off parses it), then walked for what shows.
//     Script, style, head, title, template, comments and hidden elements (the hidden attribute,
//     display:none, visibility:hidden, opacity:0, a font under 3px, near-white text on no dark
//     background, a zero box that clips, off-screen positioning) are dropped with everything inside
//     them. Style blocks apply to what their simple selectors match (review 6b round 6); one that
//     hides with a selector MarkOS can't fully match, or only some of the time, hides what its
//     subject matches (round 8). Only a subject MarkOS can't match makes the HTML unreadable.
//   - HTML that shows (almost) nothing falls back to the plain-text part, when there is one.
//   - Zero-width and bidi control characters are removed (they hide or reorder words).
//   - The text is cut at 8,000 characters.
//   - Bulk and automatic mail (List-Unsubscribe, Precedence: bulk, Auto-Submitted, no-reply
//     senders) is set aside as "newsletter or automatic".
//   - Attachments are never opened: only their names are kept.

import { createHash } from 'node:crypto'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterMap } from 'parse5'

export const MAX_MESSAGE_CHARS = 8_000

/** Zero-width, bidi controls and other invisible format characters, and C0/C1 controls except tab and newline. */
const INVISIBLE = /[​-‏‪-‮⁠-⁩﻿­᠎͏؜ᅟᅠㅤﾠ\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g

/** A UTF-16 half with no other half: not text, and the database refuses it (review 6b round 2). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** Text with every invisible or reordering character removed, line endings made \n, spaces squashed. */
export function plainText(text: string): string {
  return text.replace(LONE_SURROGATE, '').normalize('NFKC').replace(/\r\n?/g, '\n').replace(INVISIBLE, '')
    .replace(/[ \t\f\v ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

/**
 * Elements never shown, with everything inside them: what a mail app doesn't render as text
 * (head, title, script, style, template), what holds raw text no client shows (iframe, noembed,
 * noframes), and what is drawn, played or picked rather than read (svg, math, object, select …).
 * Not noscript: a mail app runs no scripts, so it shows a noscript's content (review 6b round 5).
 */
const NEVER_SHOWN = new Set(['head', 'title', 'script', 'style', 'template', 'iframe', 'noembed', 'noframes', 'svg', 'math', 'object', 'embed', 'applet', 'select', 'datalist', 'textarea', 'audio', 'video', 'canvas', 'frameset', 'frame'])
/** Elements that start and end a line of their own. */
const BLOCK = new Set(['p', 'div', 'section', 'article', 'aside', 'nav', 'address', 'center', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'footer', 'main', 'blockquote', 'table', 'caption', 'ul', 'ol', 'dl', 'dt', 'dd', 'pre', 'listing', 'xmp', 'plaintext', 'figure', 'figcaption', 'details', 'summary', 'dialog', 'fieldset', 'legend', 'form', 'hr'])
/** Table cells: a space either side, so two cells never run together. */
const CELL = new Set(['td', 'th'])

/**
 * CSS: comments out, escapes read (`disp\lay` is display), every run of white space one space
 * (review 6b round 6: so no pattern below can try a long run two ways), lower case.
 */
function cssText(style: string): string {
  return style.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-fA-F])/g, (_m, hex: string | undefined, ch: string | undefined) => {
      if (ch !== undefined) return ch
      const code = parseInt(hex!, 16)
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '�'
    })
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

/**
 * A style attribute's declarations, by property, every one in order (lower case, !important noted).
 * Each property is read from the start of its declaration, so `margin-left:-120px` is never read as
 * `left:-120px`. All are kept, not just the last (review 6b round 5): a browser drops a declaration
 * it can't read, so `display:none;display:bogus` still hides; the walk hides when any declaration of
 * a property hides, and shows again only on one it recognises.
 */
type Decls = Map<string, Array<{ value: string; important: boolean }>>
export function declarations(style: string): Decls {
  const out = new Map<string, Array<{ value: string; important: boolean }>>()
  for (const part of cssText(style).split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    const prop = part.slice(0, colon).trim()
    let value = part.slice(colon + 1).trim()
    const important = /! ?important$/.test(value)
    if (important) value = value.replace(/! ?important$/, '').trim()
    if (!prop || !value) continue
    const push = (p: string, v: string) => {
      let list = out.get(p)
      if (!list) out.set(p, (list = []))
      list.push({ value: v, important })
    }
    push(prop, value)
    // The font shorthand sets the font size too (`font:0/0 a` is font-size:0), in its place in order.
    if (prop === 'font') { const size = fontSize(value); if (size) push('font-size', size) }
  }
  return out
}

/** The font size in a `font` shorthand: the part before a `/`, else the first size-like word (a bare number other than 0 is a weight). A value with a function counts as one whole. */
function fontSize(value: string): string | undefined {
  if (FN.test(value)) return value
  const words = value.replace(/ ?\/ ?/g, '/').split(' ')
  const slash = words.find(w => w.includes('/'))
  if (slash) return slash.slice(0, slash.indexOf('/'))
  return words.find(w => FONT_KEYWORDS.has(w) || w === 'larger' || w === 'smaller' || (lengthOf(w) !== null && (/[a-z%]$/.test(w) || Number(w) === 0)))
}

/**
 * A CSS number as the grammar has it (review 6b round 8): digits with an optional fraction of at least
 * one digit, or a fraction alone, then an optional exponent. Never a bare dot (`1.`, `16.px`): a browser
 * drops such a value, so it must never override a style block's hide.
 */
const NUMBER = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?'
const UNITS = '(px|pt|pc|in|cm|mm|q|rem|em|ex|ch|vw|vh|vmin|vmax|%)'
const LENGTH = new RegExp(`^([+-]?${NUMBER})${UNITS}?$`)
const LENGTHS_IN = new RegExp(`(- ?)?(${NUMBER})${UNITS}?`, 'g')
const OPACITY = new RegExp(`^[+-]?${NUMBER}%?$`)

/** A CSS function MarkOS doesn't work out (calc, min, max, clamp) or can't know (var, env, attr). */
const FN = /\b(?:calc|min|max|clamp|var|env|attr)\(/
const UNKNOWN = /\b(?:var|env|attr)\(/

/** The lengths inside a value with a function (calc, min, max, clamp, a var's fallback), a minus before one read as its sign. */
function lengthsIn(value: string): Array<{ px: number; unit: string }> {
  const out: Array<{ px: number; unit: string }> = []
  for (const m of value.matchAll(LENGTHS_IN)) {
    const l = lengthOf(`${m[1] ? '-' : ''}${m[2]}${m[3] ?? ''}`)
    if (l) out.push(l)
  }
  return out
}
/** The lengths a value holds: itself, or those inside its function. */
const lengths = (v: string) => FN.test(v) ? lengthsIn(v) : [lengthOf(v)].filter(l => l !== null)

// Name lookups are Maps (review 6b round 8): a plain object answers `constructor` or `__proto__` too.
const PX = new Map<string, number>([['px', 1], ['pt', 4 / 3], ['pc', 16], ['in', 96], ['cm', 96 / 2.54], ['mm', 96 / 25.4], ['q', 96 / 101.6], ['rem', 16], ['em', 16], ['ex', 8], ['ch', 8], ['vw', 10], ['vh', 10], ['vmin', 10], ['vmax', 10]])

/** A CSS length: its size in px (em counted as 16px), or a percentage; unitless is px (quirks mode, where most mail is read). Null when it isn't one. */
function lengthOf(value: string): { px: number; unit: string } | null {
  const m = LENGTH.exec(value.trim())
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n)) return null
  const unit = m[2] ?? 'px'
  return { px: unit === '%' ? n : n * PX.get(unit)!, unit }
}

const FONT_KEYWORDS = new Set(['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large', 'initial'])
const KEEPS = new Set(['inherit', 'unset', 'revert', 'revert-layer'])
const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer'])
const VISIBILITY = new Set(['visible', 'hidden', 'collapse', 'inherit', 'initial', 'unset', 'revert', 'revert-layer'])
/**
 * Named colors the walk knows, as hex: the common ones, and the near-white ones (review 6b round 6).
 * Any other name leaves what it inherits. canvastext, windowtext and initial are the default text color.
 */
const NAMED_HEX = new Map(Object.entries({
  black: '000000', white: 'ffffff', gray: '808080', grey: '808080', silver: 'c0c0c0', red: 'ff0000', maroon: '800000', orange: 'ffa500', yellow: 'ffff00', olive: '808000',
  lime: '00ff00', green: '008000', teal: '008080', aqua: '00ffff', cyan: '00ffff', blue: '0000ff', navy: '000080', fuchsia: 'ff00ff', magenta: 'ff00ff', purple: '800080',
  brown: 'a52a2a', pink: 'ffc0cb', gold: 'ffd700', darkgray: 'a9a9a9', darkgrey: 'a9a9a9', dimgray: '696969', dimgrey: '696969', lightgray: 'd3d3d3', lightgrey: 'd3d3d3',
  gainsboro: 'dcdcdc', whitesmoke: 'f5f5f5', darkblue: '00008b', darkred: '8b0000', darkgreen: '006400', slategray: '708090', slategrey: '708090', darkslategray: '2f4f4f',
  darkslategrey: '2f4f4f', steelblue: '4682b4', royalblue: '4169e1', dodgerblue: '1e90ff', midnightblue: '191970', firebrick: 'b22222', crimson: 'dc143c', tomato: 'ff6347',
  coral: 'ff7f50', indigo: '4b0082', violet: 'ee82ee', orchid: 'da70d6', beige: 'f5f5dc', ivory: 'fffff0', linen: 'faf0e6', snow: 'fffafa', tan: 'd2b48c', khaki: 'f0e68c',
  salmon: 'fa8072', chocolate: 'd2691e', sienna: 'a0522d', seagreen: '2e8b57', forestgreen: '228b22', darkorange: 'ff8c00',
  ghostwhite: 'f8f8ff', floralwhite: 'fffaf0', azure: 'f0ffff', mintcream: 'f5fffa', honeydew: 'f0fff0', aliceblue: 'f0f8ff', seashell: 'fff5ee', lavenderblush: 'fff0f5',
  oldlace: 'fdf5e6', lightyellow: 'ffffe0', cornsilk: 'fff8dc', lemonchiffon: 'fffacd', lightcyan: 'e0ffff', papayawhip: 'ffefd5', blanchedalmond: 'ffebcd', mistyrose: 'ffe4e1',
  lavender: 'e6e6fa', canvastext: '000000', windowtext: '000000', initial: '000000',
}))
const NAMED_COLORS = new Set(NAMED_HEX.keys())
// Color functions as every client reads them (review 6b round 8): `rgb(bogus)`, `rgb(0,0 0)` or
// `lab(0,0,0)` is no color, and a browser drops it. Commas only in rgb, rgba, hsl and hsla, all of them
// commas (legacy rgb all numbers or all percentages, legacy hsl's saturation and lightness
// percentages, no `none`); otherwise spaces, with an optional `/ alpha`. One space at most between
// parts (the CSS is squashed already), so no pattern can try a long run two ways.
const CN = `[+-]?${NUMBER}`
const CP = `${CN}%`
const CNP = `${CN}%?`
const HUE = `${CN}(?:deg|rad|grad|turn)?`
const LEGACY_RGB = `rgba?\\( ?(?:${CN}(?: ?, ?${CN}){2}|${CP}(?: ?, ?${CP}){2})(?: ?, ?${CNP})? ?\\)`
const LEGACY_HSL = `hsla?\\( ?${HUE} ?, ?${CP} ?, ?${CP}(?: ?, ?${CNP})? ?\\)`
const M = `(?:${CNP}|none)`
const MH = `(?:${HUE}|none)`
const ALPHA = `(?: ?/ ?${M})?`
const MODERN = `(?:rgba?|lab|oklab)\\( ?${M} ${M} ${M}${ALPHA} ?\\)|(?:hsla?|hwb)\\( ?${MH} ${M} ${M}${ALPHA} ?\\)|(?:lch|oklch)\\( ?${M} ${M} ${MH}${ALPHA} ?\\)`
const COLOR_FN = new RegExp(`^(?:${LEGACY_RGB}|${LEGACY_HSL}|${MODERN})$`)
/** Whether a value is a color the walk recognises (hex, a color function or a common name), see-through or not. */
const isColor = (v: string) => /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v) || (v.length <= 120 && COLOR_FN.test(v)) || NAMED_COLORS.has(v) || v === 'transparent'

/** The longest style attribute read; a longer one hides its element (review 6b round 6). */
export const MAX_STYLE_CHARS = 8_192

/** What an element's own attributes and style do to what shows of it: hide it all, or set a property its children inherit. */
interface Seen { gone: boolean; visibility?: boolean; font?: number; color?: boolean; white?: boolean; dark?: boolean }

/** Text whose font is smaller than this many px is hidden (review 6b round 6). */
export const MIN_FONT_PX = 3
/** The font size a mail app starts from. */
const DEFAULT_FONT_PX = 16
/** Font size keywords, roughly in px (smaller and larger scale the parent's size). */
const KEYWORD_PX = new Map<string, number>([['xx-small', 9], ['x-small', 10], ['small', 13], ['medium', 16], ['large', 18], ['x-large', 24], ['xx-large', 32], ['xxx-large', 48], ['initial', 16]])

/**
 * What a font-size value gives, worked out once: a size in px, or a factor of the parent's size.
 * px, pt and the other absolute units are as they are, rem from 16px, em and % times the parent's
 * size (ex and ch half of it), a keyword roughly. Undefined when it leaves the parent's size (a value
 * a browser drops). A bare number is px only when it hides (quirks mode, where most mail is read;
 * round 5 kept `font-size:14` from showing text again). A size worked out by a function is 0 when it
 * may come to nothing (an unknown value, a subtraction, a product or quotient, or any length in it
 * under MIN_FONT_PX) and otherwise leaves the parent's size.
 */
function fontSizeOf(v: string): { px: number } | { rel: number } | undefined {
  if (FN.test(v)) return UNKNOWN.test(v) || /[*/]| - |\( ?-/.test(v) || lengthsIn(v).some(l => l.px < MIN_FONT_PX) ? { px: 0 } : undefined
  const keyword = KEYWORD_PX.get(v)
  if (keyword !== undefined) return { px: keyword }
  if (v === 'smaller') return { rel: 1 / 1.2 }
  if (v === 'larger') return { rel: 1.2 }
  const l = lengthOf(v)
  if (!l) return undefined
  if (!/[a-z%]$/.test(v)) return l.px < MIN_FONT_PX ? { px: l.px } : undefined
  const n = parseFloat(v)
  if (l.unit === '%') return { rel: n / 100 }
  if (l.unit === 'em') return { rel: n }
  if (l.unit === 'ex' || l.unit === 'ch') return { rel: n / 2 }
  return { px: l.px }
}

/** Whether a color is see-through: transparent, or an alpha of 0. */
function clearColor(v: string): boolean {
  if (v === 'transparent') return true
  if (/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(v)) return true
  const fn = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((.*)\)$/.exec(v)
  if (!fn) return false
  const parts = fn[1].split(/[ ,/]+/).filter(Boolean)
  const hasAlpha = fn[1].includes('/') || parts.length === 4
  if (!hasAlpha) return false
  const a = parts[parts.length - 1]
  const n = a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a)
  return Number.isFinite(n) && n <= 0.05
}

/**
 * How light a color looks over a white page, 0 (black) to 1 (white): its HSL lightness with its alpha
 * laid over white. Null when the walk can't tell (hwb, a name it doesn't know, a value with a function).
 */
function lightness(v: string): number | null {
  const fromRgb = (r: number, g: number, b: number, a: number) => {
    const l = Math.min(1, Math.max(0, (Math.max(r, g, b) + Math.min(r, g, b)) / 2))
    const alpha = Math.min(1, Math.max(0, a))
    return l * alpha + (1 - alpha)
  }
  const hex = (h: string) => {
    const x = h.length <= 4 ? [...h].map(c => c + c).join('') : h
    const n = (i: number) => parseInt(x.slice(i, i + 2), 16) / 255
    return fromRgb(n(0), n(2), n(4), x.length === 8 ? n(6) : 1)
  }
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v)) return hex(v.slice(1))
  const named = NAMED_HEX.get(v)
  if (named !== undefined) return hex(named)
  if (v.length > 120) return null
  const fn = /^(rgba?|hsla?|lab|lch|oklab|oklch)\(([^()]*)\)$/.exec(v)
  if (!fn) return null
  const parts = fn[2].split(/[ ,/]+/).filter(Boolean)
  if (parts.length < 3) return null
  const num = (p: string | undefined, whole: number) => p === undefined ? 1 : p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / whole
  const alpha = num(parts[3], 1)
  const grey = (l: number) => fromRgb(l, l, l, alpha)
  const l = fn[1].startsWith('rgb') ? fromRgb(num(parts[0], 255), num(parts[1], 255), num(parts[2], 255), alpha)
    : fn[1].startsWith('hsl') ? grey(num(parts[2], 100))
      : fn[1] === 'lab' || fn[1] === 'lch' ? grey(num(parts[0], 100))
        : grey(num(parts[0], 1))
  return Number.isFinite(l) ? l : null
}

/** Text this light or lighter is near-white: unreadable on a white page (review 6b round 6). */
export const NEAR_WHITE = 0.95
/** A background darker than this is one near-white text reads on (dark mode, a brand-color button). */
const DARK_BACKGROUND = 0.8

/** A color in an old HTML attribute (`<font color=white>`, `bgcolor="000"`): a color, or six or three hex digits. */
function attrColor(raw: string | undefined): string | undefined {
  const v = (raw ?? '').trim().toLowerCase()
  if (!v || v === 'transparent') return undefined
  if (isColor(v)) return v
  if (/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(v)) return `#${v}`
  return undefined
}

/** Names that are no background color (a background's initial value is see-through). */
const NOT_BACKGROUND = new Set(['initial', 'canvastext', 'windowtext'])
/**
 * A value cut at `sep` where it is outside parentheses, brackets and quotes, in one pass; null when
 * one is left open or closed by the wrong kind. Pieces are as they are (an empty one is kept).
 */
function splitTop(v: string, sep: (c: string) => boolean): string[] | null {
  const out: string[] = []
  const open: string[] = []
  let quote = ''
  let start = 0
  for (let i = 0; i < v.length; i++) {
    const c = v[i]
    if (quote) { if (c === quote) quote = ''; continue }
    if (c === '"' || c === "'") quote = c
    else if (c === '(') open.push(')')
    else if (c === '[') open.push(']')
    else if (c === ')' || c === ']') { if (open.pop() !== c) return null }
    else if (!open.length && sep(c)) { out.push(v.slice(start, i)); start = i + 1 }
  }
  if (open.length || quote) return null
  out.push(v.slice(start))
  return out
}

const GRADIENT = /^(?:-webkit-|-moz-|-o-|-ms-)?(?:repeating-)?(?:linear|radial|conic)-gradient\(/
/** The first color of a gradient's stops, if any. */
function gradientColor(g: string): string | undefined {
  for (const stop of splitTop(g.slice(g.indexOf('(') + 1, -1), c => c === ',') ?? []) {
    for (const w of splitTop(stop, c => c === ' ') ?? []) if (isColor(w)) return w
  }
  return undefined
}

const EDGE_X = new Set(['left', 'right'])
const EDGE_Y = new Set(['top', 'bottom'])
const ATTACHMENT = new Set(['scroll', 'fixed', 'local'])
const REPEAT_ONE = new Set(['repeat-x', 'repeat-y'])
const REPEAT = new Set(['repeat', 'no-repeat', 'space', 'round'])
const BOX_WORDS = new Set(['border-box', 'padding-box', 'content-box', 'text'])
const isLength = (t: string) => lengthOf(t) !== null
const onX = (t: string) => EDGE_X.has(t) || t === 'center'
const onY = (t: string) => EDGE_Y.has(t) || t === 'center'
const positionWord = (t: string) => onX(t) || onY(t) || isLength(t)
/** Whether 1 to 4 words make a background position (`center`, `left 10px`, `right 10px top 5px` …). */
function position(ts: readonly string[]): boolean {
  if (ts.length === 1) return true
  if (ts.length === 2) return ((onX(ts[0]) || isLength(ts[0])) && (onY(ts[1]) || isLength(ts[1]))) || (onY(ts[0]) && onX(ts[1]))
  // Three or four: two keywords on different axes, an edge keyword followed by at most one length.
  const groups: Array<{ word: string; offset: boolean }> = []
  for (const t of ts) {
    const g = groups[groups.length - 1]
    if (isLength(t)) { if (!g || g.offset || g.word === 'center') return false; g.offset = true } else groups.push({ word: t, offset: false })
  }
  if (groups.length !== 2) return false
  const [a, b] = [groups[0].word, groups[1].word]
  return (onX(a) && onY(b)) || (onY(a) && onX(b))
}
/**
 * One background layer's words, read by the shorthand's grammar: each part at most once (an image,
 * a position with an optional `/ size` after it, a repeat, an attachment, up to two boxes, and in the
 * last layer a color). Undefined when it isn't one; else the layer's first color, if any.
 */
function backgroundLayer(ws: readonly string[], last: boolean): { color?: string } | undefined {
  const seen = new Set<string>()
  const once = (part: string) => { if (seen.has(part)) return false; seen.add(part); return true }
  let color: string | undefined
  let boxes = 0
  for (let i = 0; i < ws.length;) {
    const t = ws[i]
    if (isColor(t)) {
      if (!last || !once('color')) return undefined
      if (color === undefined && !NOT_BACKGROUND.has(t)) color = t
      i++
    } else if (t === 'none' || (t.startsWith('url(') && t.endsWith(')')) || (GRADIENT.test(t) && t.endsWith(')'))) {
      if (!once('image')) return undefined
      if (color === undefined && t !== 'none' && !t.startsWith('url(')) color = gradientColor(t)
      i++
    } else if (ATTACHMENT.has(t)) { if (!once('attachment')) return undefined; i++ }
    else if (REPEAT_ONE.has(t)) { if (!once('repeat')) return undefined; i++ }
    else if (REPEAT.has(t)) { if (!once('repeat')) return undefined; i += REPEAT.has(ws[i + 1] ?? '') ? 2 : 1 }
    else if (BOX_WORDS.has(t)) { if (++boxes > 2) return undefined; i++ }
    else if (positionWord(t)) {
      if (!once('position')) return undefined
      const start = i
      while (i < ws.length && positionWord(ws[i])) i++
      if (i - start > 4 || !position(ws.slice(start, i))) return undefined
      if (ws[i] === '/') {
        i++
        const one = ws[i] ?? ''
        if (one === 'cover' || one === 'contain') i++
        else {
          const size = (w: string | undefined) => w !== undefined && (w === 'auto' || isLength(w))
          if (!size(one)) return undefined
          i += size(ws[i + 1]) ? 2 : 1
        }
      }
    } else return undefined
  }
  return { color }
}
/**
 * What a background value paints (review 6b round 8): null when MarkOS doesn't read the whole value
 * (a browser may drop it: `black-ish`, `black black`, `#000 1.px`, `var(--x, #000)`), else its color,
 * if it has one. background-color is one color; the background shorthand is layers read by its
 * grammar (backgroundLayer), with a color only in the last. The color is the first one in it, a
 * gradient's first stop counted (`linear-gradient(#111, #333)` is dark).
 */
function backgroundOf(v: string, shorthand: boolean): { color?: string } | null {
  if (isColor(v)) return NOT_BACKGROUND.has(v) ? {} : { color: v }
  if (!shorthand) return null
  const layers = splitTop(v, c => c === ',')
  if (!layers) return null
  let color: string | undefined
  for (let k = 0; k < layers.length; k++) {
    // Words, with each `/` outside parentheses a word of its own.
    const ws = splitTop(layers[k], c => c === ' ')!.filter(Boolean).flatMap(w => splitTop(w, c => c === '/')!.flatMap((x, j) => (j ? ['/', x] : [x])).filter(Boolean))
    if (!ws.length) return null
    const layer = backgroundLayer(ws, k === layers.length - 1)
    if (!layer) return null
    color ??= layer.color
  }
  return { color }
}

/** Elements a browser paints a bgcolor attribute on (on a div or span it is ignored). */
const BGCOLOR_TAGS = new Set(['body', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'marquee'])

/** Whether a background color is one near-white text reads on: true dark, false light, undefined see-through or unknown. */
function darkBackground(color: string | undefined): boolean | undefined {
  if (color === undefined || clearColor(color)) return undefined
  const l = lightness(color)
  return l === null ? undefined : l < DARK_BACKGROUND
}

/** Whether a box of this size is (nearly) nothing: 1px or less. */
const tiny = (v: string) => { const ls = lengths(v); return ls.length > 0 && ls.every(l => l.unit !== '%' && l.px <= 1) }

/**
 * How an element's attributes hide it, or what they set for its children (its font size from its
 * parent's, `parentFont` px). `matched` holds what the style-block rules it matches do, in source
 * order; its own style comes after them (review 6b round 6).
 */
export function seen(el: Pick<Element, 'tagName' | 'attrs'>, parentFont = DEFAULT_FONT_PX, matched: readonly Effect[] = []): Seen {
  const attr = (name: string) => el.attrs.find(a => a.name === name)?.value
  if (attr('hidden') !== undefined) return { gone: true }
  // Not aria-hidden (review 6b round 6): it hides from a screen reader, not from the eye.
  // A dialog that isn't open isn't drawn.
  if (el.tagName === 'dialog' && attr('open') === undefined) return { gone: true }
  const style = attr('style')
  // Old color attributes, which any style overrides: `<font color>` sets the text color, bgcolor the background.
  const fontColor = el.tagName === 'font' ? attrColor(attr('color')) : undefined
  const bgAttr = BGCOLOR_TAGS.has(el.tagName) ? darkBackground(attrColor(attr('bgcolor'))) : undefined
  const fromAttrs = () => {
    const out: Seen = { gone: false }
    if (fontColor !== undefined) out.white = (lightness(fontColor) ?? 0) >= NEAR_WHITE
    if (bgAttr !== undefined) out.dark = bgAttr
    return out
  }
  if (!style && !matched.length) return fromAttrs()
  // A style longer than any a mail app writes hides (review 6b round 6): reading it costs time, never text.
  if (style && style.length > MAX_STYLE_CHARS) return { gone: true }
  return styleSeen(matched, style ? effectOf(declarations(style)) : undefined, fromAttrs(), parentFont)
}

// What declarations do, worked out once (review 6b round 7). A style-block rule's declarations are
// read when the sheet is read, never again per element it matches: matching an element only folds
// together the facts already worked out, so a long value costs once, not once per element.

/** A property's declarations at one level of the cascade (normal or !important), worked out once. */
interface Level {
  /** Holds a value a browser accepts for the property: an element's own such declaration overrides a style block's. */
  ok: boolean
  /** One hides the element by itself (display:none, opacity:0, off-screen, a function MarkOS can't work out …). */
  hides: boolean
  /** Overflow that clips; a box of (nearly) no size. Together they hide. */
  clips: boolean
  tiny: boolean
  /** One hides what inherits it: visibility hidden or collapse, a see-through color. */
  off: boolean
  /** A near-white color. */
  white: boolean
  /** The smallest font size declared: absolute px, and as a factor of the parent's (Infinity: none). */
  minPx: number
  minRel: number
  /** What the declaration that applies at this level sets, among those a browser accepts. */
  last?: Last
  /** Color only: the last declaration that is a color, and whether its lightness is known. */
  lastColor?: { known: boolean }
}
interface Last { vis?: boolean; px?: number; rel?: number; keep?: boolean; color?: boolean; dark?: boolean }
/** What a set of declarations does, by property: normal and !important. */
export type Effect = Map<string, { n: Level; i: Level }>

/** Properties the walk reads; any other is left out of an Effect. */
const READ = new Set(['display', 'opacity', 'visibility', 'filter', 'color', 'transform', 'clip', 'clip-path', 'overflow', 'overflow-x', 'overflow-y',
  'height', 'max-height', 'width', 'max-width', 'left', 'top', 'right', 'bottom', 'text-indent', 'margin-left', 'margin-top', 'margin', 'font-size', 'background', 'background-color'])
/** Properties where a function MarkOS can't work out (`display:var(--x,none)`, `opacity:calc(0)`) hides. */
const HIDING_FN = new Set(['display', 'opacity', 'visibility', 'filter', 'color', 'transform', 'clip', 'clip-path'])
const OVERFLOW = new Set(['overflow', 'overflow-x', 'overflow-y'])
const BOX = new Set(['height', 'max-height', 'width', 'max-width'])
/** Off-screen: pushed far left or up (or very far right or down), indented out of sight. */
const FAR = new Map<string, number>([['left', -100], ['top', -100], ['text-indent', -100], ['right', -1000], ['bottom', -1000], ['margin-left', -1000], ['margin-top', -1000]])

/** Whether one declaration hides its element by itself. */
function hidesAlone(p: string, v: string): boolean {
  if (HIDING_FN.has(p) && FN.test(v)) return true
  const far = FAR.get(p)
  if (far !== undefined && lengths(v).some(l => l.unit === '%' ? l.px <= -100 : l.px <= far)) return true
  if ((p === 'left' || p === 'top') && lengths(v).some(l => l.unit !== '%' && l.px >= 5000)) return true
  switch (p) {
    case 'display': return /^none\b/.test(v)
    case 'opacity': { const n = v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v); return Number.isFinite(n) && n < 0.1 }
    case 'filter': return /\bopacity\( ?0*(?:\.0+)?%? ?\)/.test(v)
    case 'margin': return (FN.test(v) ? lengthsIn(v) : v.split(' ').map(lengthOf)).some(l => !!l && l.unit !== '%' && l.px <= -1000)
    // Scaled to nothing, or moved far away.
    case 'transform': return /\bscale(?:x|y|3d)?\( ?0*(?:\.0*)? ?[,)]/.test(v) || /\btranslate(?:x|y|3d)?\( ?- ?\d{3}/.test(v) || /\btranslate\([^,)]{0,64}, ?- ?\d{3}/.test(v)
    // Clipped to nothing.
    case 'clip': {
      const rect = /^rect\(([^)]*)\)$/.exec(v)
      if (!rect) return false
      const [t, r, b, l] = rect[1].split(/[\s,]+/).filter(Boolean).map(x => lengthOf(x)?.px ?? NaN)
      return b <= t || r <= l
    }
    case 'clip-path': return /^inset\( ?(?:[5-9]\d|\d{3,})(?:\.\d+)?%/.test(v) || /^circle\( ?0*(?:\.0*)?(?:px|%)? ?(?:at\b|\))/.test(v)
  }
  return false
}

/** Display keywords every mail app's browser accepts, one at a time. */
const DISPLAY = new Set(['none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table', 'inline-table', 'table-row', 'table-cell',
  'table-row-group', 'table-header-group', 'table-footer-group', 'table-column', 'table-column-group', 'table-caption', 'list-item', 'contents', 'flow-root'])
const OVERFLOW_VALUES = new Set(['visible', 'hidden', 'clip', 'scroll', 'auto'])
/** A length with a unit (or 0), no function: one a browser accepts outside quirks mode. */
const unitLength = (v: string) => !FN.test(v) && lengthOf(v) !== null && (/[a-z%]$/.test(v) || Number(v) === 0)
const OFFSETS = new Set(['left', 'top', 'right', 'bottom', 'margin-left', 'margin-top'])

/**
 * Whether a browser accepts this value for this property (review 6b round 7): only such a value in an
 * element's own style overrides a style block's (`style="display:bogus"` is dropped, so `.x{display:none}`
 * still hides). Narrow on purpose: one display or overflow keyword, auto or none only where the
 * property takes it, a unit on any length but 0, no negative box size. A value not known here never
 * overrides, so the block's still counts.
 */
function recognised(p: string, v: string): boolean {
  // inherit, initial, unset, revert and revert-layer never override (review 6b round 8): what they come
  // to depends on a cascade MarkOS doesn't work out (revert-layer goes back to the style block's own value).
  if (CSS_WIDE.has(v)) return false
  switch (p) {
    case 'display': return DISPLAY.has(v)
    case 'opacity': return OPACITY.test(v)
    case 'visibility': return VISIBILITY.has(v)
    case 'color': return v === 'currentcolor' || isColor(v)
    case 'font-size': return fontSizeOf(v) !== undefined
    case 'background-color': case 'background': return backgroundOf(v, p === 'background') !== null
    case 'overflow': case 'overflow-x': case 'overflow-y': return OVERFLOW_VALUES.has(v)
    case 'margin': { const words = v.split(' '); return words.length <= 4 && words.every(w => w === 'auto' || unitLength(w)) }
    case 'height': case 'width': return v === 'auto' || (unitLength(v) && !v.startsWith('-'))
    case 'max-height': case 'max-width': return v === 'none' || (unitLength(v) && !v.startsWith('-'))
    case 'text-indent': return unitLength(v)
    case 'filter': case 'transform': case 'clip-path': return v === 'none'
    case 'clip': return v === 'auto'
  }
  return OFFSETS.has(p) && (v === 'auto' || unitLength(v))
}

const newLevel = (): Level => ({ ok: false, hides: false, clips: false, tiny: false, off: false, white: false, minPx: Infinity, minRel: Infinity })

/** One declaration's facts, added to its level. */
function addTo(l: Level, p: string, v: string): void {
  if (recognised(p, v)) l.ok = true
  if (hidesAlone(p, v)) l.hides = true
  if (OVERFLOW.has(p) && /\b(?:hidden|clip)\b/.test(v)) l.clips = true
  if (BOX.has(p) && tiny(v)) l.tiny = true
  if (p === 'visibility') {
    if (v === 'hidden' || v === 'collapse') l.off = true
    if (VISIBILITY.has(v)) l.last = { vis: v === 'visible' }
  } else if (p === 'font-size') {
    const size = KEEPS.has(v) ? undefined : fontSizeOf(v)
    if (size && 'px' in size) l.minPx = Math.min(l.minPx, size.px)
    if (size && 'rel' in size) l.minRel = Math.min(l.minRel, size.rel)
    if (KEEPS.has(v)) l.last = { keep: true }
    else if (size) l.last = size
  } else if (p === 'color') {
    if (clearColor(v)) l.off = true
    const light = lightness(v)
    if ((light ?? 0) >= NEAR_WHITE) l.white = true
    const color = isColor(v)
    if (color || KEEPS.has(v) || v === 'currentcolor') l.last = { color }
    if (color) l.lastColor = { known: light !== null }
  } else if (p === 'background-color' || p === 'background') {
    // A background MarkOS reads whole sets what is behind the text: dark, light, or nothing of its own (a url, none).
    const bg = backgroundOf(v, p === 'background')
    if (bg) l.last = { dark: darkBackground(bg.color) }
  }
}

/** What a set of declarations does, worked out once. */
export function effectOf(css: Decls): Effect {
  const out: Effect = new Map()
  for (const [p, list] of css) {
    if (!READ.has(p)) continue
    const prop = { n: newLevel(), i: newLevel() }
    for (const d of list) addTo(d.important ? prop.i : prop.n, p, d.value)
    out.set(p, prop)
  }
  return out
}

/** A property's levels folded together: any that hides hides; the last that applies, normal and !important. */
interface Folded { hides: boolean; clips: boolean; tiny: boolean; off: boolean; white: boolean; minPx: number; minRel: number; lastN?: Last; lastI?: Last; colorN?: { known: boolean }; colorI?: { known: boolean } }

/**
 * What the style-block rules an element matches (`sheet`, in source order) and its own style do,
 * over what its attributes set (`out`). Any declaration of a property that hides hides (a browser
 * may drop a later one it can't read); an inherited property shows again only on the declaration
 * that applies, among those a browser accepts: the last, unless an earlier one is !important.
 * The element's own declaration of a property, one a browser accepts, overrides the style blocks'
 * (review 6b round 7: `a{color:#fff}` with `<a style="color:#0066cc">` is a blue link), unless the
 * block's is !important and its own isn't.
 */
function styleSeen(sheet: readonly Effect[], own: Effect | undefined, out: Seen, parentFont: number): Seen {
  const folded = new Map<string, Folded>()
  const take = (f: Folded, l: Level, important: boolean) => {
    f.hides ||= l.hides; f.clips ||= l.clips; f.tiny ||= l.tiny; f.off ||= l.off; f.white ||= l.white
    f.minPx = Math.min(f.minPx, l.minPx); f.minRel = Math.min(f.minRel, l.minRel)
    if (important) { if (l.last) f.lastI = l.last; if (l.lastColor) f.colorI = l.lastColor } else { if (l.last) f.lastN = l.last; if (l.lastColor) f.colorN = l.lastColor }
  }
  const fold = (e: Effect, fromSheet: boolean) => {
    for (const [p, prop] of e) {
      const mine = fromSheet ? own?.get(p) : undefined
      let f = folded.get(p)
      if (!f) folded.set(p, (f = { hides: false, clips: false, tiny: false, off: false, white: false, minPx: Infinity, minRel: Infinity }))
      if (!(mine?.n.ok || mine?.i.ok)) take(f, prop.n, false)
      if (!mine?.i.ok) take(f, prop.i, true)
    }
  }
  for (const e of sheet) fold(e, true)
  if (own) fold(own, false)
  const all = [...folded.values()]
  // A box of (nearly) no size that clips what overflows it hides, as does any declaration that hides by itself.
  if (all.some(f => f.hides) || (all.some(f => f.clips) && [...BOX].some(p => folded.get(p)?.tiny))) return { gone: true }
  const last = (f: Folded | undefined) => f && (f.lastI ?? f.lastN)
  // Visibility: hidden or collapse hides; visible shows again.
  const vis = folded.get('visibility')
  if (vis?.off) out.visibility = false
  else if (last(vis)?.vis) out.visibility = true
  // Font size, worked out from the parent's (review 6b round 6): any declaration that comes to under
  // MIN_FONT_PX sets it (so 0.1em of 16px hides, and 2em of it shows again); otherwise the one that
  // applies among those a browser reads. An absolute size or a keyword shows again (MJML and hybrid
  // layouts); a relative size of nothing is still nothing.
  const size = folded.get('font-size')
  if (size) {
    const small = Math.min(size.minPx, size.minRel * parentFont)
    if (small < MIN_FONT_PX) out.font = small
    else {
      const l = last(size)
      if (l && !l.keep) out.font = l.px ?? l.rel! * parentFont
    }
  }
  // Color: see-through hides; a child's own recognised color shows again.
  const color = folded.get('color')
  if (color?.off) out.color = false
  else if (last(color)?.color) out.color = true
  // Near-white text (review 6b round 6): any color declaration that is near-white makes it so; the
  // color that applies, when it is a darker one, makes it readable again. It hides only where no
  // ancestor (or the element itself) has a dark background: the nearest background decides.
  if (color?.white) out.white = true
  else if ((color?.colorI ?? color?.colorN)?.known) out.white = false
  const bg = last(folded.get('background-color')) ?? last(folded.get('background'))
  if (bg?.dark !== undefined) out.dark = bg.dark
  return out
}

// Style blocks (review 6b round 6). A mail app applies a message's <style> rules, so
// `<style>.x{display:none}</style><div class="x">` hides. MarkOS reads them itself: rules whose
// selector is simple (a tag or *, .class, #id, [attr] or [attr=value], joined in one compound, in a
// comma list) apply to the elements they match, before the element's own style, with the same
// hiding rules. Rules inside @media all or screen apply.
//
// A rule that would hide but whose selector is anything else (descendant, child or sibling
// combinators, `[data-ogsc] .x`) hides what its subject, the last compound, matches, wherever it is
// (round 8: over-hiding is the safe direction, and responsive or dark-mode mail stays readable); a
// rule whose subject no element matches hides nothing. Only when the subject itself can't be matched
// (a pseudo-class or pseudo-element other than hover and focus, an attribute operator other than =),
// or the selector has an escape or a comment, or the rule is nested, is the HTML unreadable (the
// plain part is used, else the message is set aside with why). Near-white text alone never counts
// as hiding here: its background is unknowable from the rule (round 7).
//
// Rules that apply only some of the time (round 7): inside another @media (print, a phone's width,
// dark mode), @supports, @layer, @container or any other block at-rule, or in a <style media> other
// than all or screen. One that really hides is never skipped silently: what its subject matches is
// hidden, whatever the element's own style says (round 8; round 7 made the HTML unreadable). Past
// four deep, a block isn't read rule by rule: anything in it that hides makes the HTML unreadable.
// @keyframes, @font-face, @page and the like hold no rules for elements and are skipped.

/** The most style-block text read, and the most selectors; more makes the HTML unreadable. */
export const MAX_SHEET_CHARS = 100_000
export const MAX_SHEET_SELECTORS = 4_000
/** The longest declaration read in a style block; a longer one makes the HTML unreadable (review 6b round 7). */
export const MAX_SHEET_DECL_CHARS = 1_024
/** The most rule checks one walk makes against elements; more makes the HTML unreadable. */
const MAX_MATCH_CHECKS = 500_000

class Unreadable extends Error {}

/** One simple selector: a tag (or any), classes, ids and attributes, all of which must match. */
interface Compound { tag?: string; classes: string[]; ids: string[]; attrs: Array<{ name: string; value?: string }> }
interface Rule { sel: Compound; effect: Effect; order: number; weight: number }
/** Rules by the part of their selector a lookup finds them by. */
interface Index { byId: Map<string, Rule[]>; byClass: Map<string, Rule[]>; byAttr: Map<string, Rule[]>; byTag: Map<string, Rule[]>; any: Rule[]; size: number }
/**
 * The rules that apply (`main`), and those that hide what they match (`cond`): rules that really hide
 * only some of the time, and the subjects of hiding rules MarkOS can't fully match (review 6b round 8).
 */
interface Sheet { main: Index; cond: Index }

const newIndex = (): Index => ({ byId: new Map(), byClass: new Map(), byAttr: new Map(), byTag: new Map(), any: [], size: 0 })
function addRule(ix: Index, rule: Rule): void {
  const { sel } = rule
  const into = (m: Map<string, Rule[]>, k: string) => { const l = m.get(k); if (l) l.push(rule); else m.set(k, [rule]) }
  if (sel.ids.length) into(ix.byId, sel.ids[0])
  else if (sel.classes.length) into(ix.byClass, sel.classes[0])
  else if (sel.attrs.length) into(ix.byAttr, sel.attrs[0].name)
  else if (sel.tag) into(ix.byTag, sel.tag)
  else ix.any.push(rule)
  ix.size++
}

const identChar = (c: string) => /[a-z0-9_-]/.test(c) || c.charCodeAt(0) >= 0x80

/** A selector as one compound, or null when it is anything more (lower case already). */
function compound(sel: string): Compound | null {
  const out: Compound = { classes: [], ids: [], attrs: [] }
  let i = 0
  const ident = () => { const start = i; while (i < sel.length && identChar(sel[i])) i++; return sel.slice(start, i) }
  const spaces = () => { while (sel[i] === ' ') i++ }
  if (sel[i] === '*') i++
  else if (sel[i] && identChar(sel[i])) out.tag = ident()
  while (i < sel.length) {
    const c = sel[i++]
    if (c === '.' || c === '#') {
      const name = ident()
      if (!name) return null
      ;(c === '.' ? out.classes : out.ids).push(name)
    } else if (c === '[') {
      spaces()
      const name = ident()
      if (!name) return null
      spaces()
      let value: string | undefined
      if (sel[i] === '=') {
        i++
        spaces()
        const q = sel[i]
        if (q === '"' || q === "'") {
          const end = sel.indexOf(q, i + 1)
          if (end < 0) return null
          value = sel.slice(i + 1, end)
          i = end + 1
        } else {
          value = ident()
          if (!value) return null
        }
        spaces()
      }
      if (sel[i++] !== ']') return null
      out.attrs.push({ name, value })
    } else return null
  }
  // Each part once (`.a.a.a` is `.a`), so a check stops at the first part an element lacks.
  const seenAttrs = new Set<string>()
  return {
    tag: out.tag, classes: [...new Set(out.classes)], ids: [...new Set(out.ids)],
    attrs: out.attrs.filter(a => { const k = `${a.name}=${a.value ?? ''}${a.value === undefined ? '' : '\u0000'}`; if (seenAttrs.has(k)) return false; seenAttrs.add(k); return true }),
  }
}

/**
 * A selector's subject: its last compound, after the last combinator (a space, >, + or ~) outside
 * brackets, parentheses and quotes. Null when there is none (`.a >`) or a bracket is left open.
 */
function subjectOf(sel: string): string | null {
  const parts = splitTop(sel, c => c === ' ' || c === '>' || c === '+' || c === '~')
  const last = parts?.[parts.length - 1]
  return last ? last : null
}

/** Pseudo-classes that apply only while a person points at or clicks: never at rest, so never what a reader sees first. */
const ACTION_PSEUDO = [':hover', ':active', ':focus', ':focus-within', ':focus-visible']
const onlyOnAction = (sel: string) => {
  let end = sel.length
  let any = false
  for (let again = true; again;) {
    again = false
    for (const p of ACTION_PSEUDO) if (end >= p.length && sel.startsWith(p, end - p.length)) { end -= p.length; again = any = true }
  }
  return any && compound(sel.slice(0, end)) !== null
}

/**
 * Whether a rule really hides what it applies to, read on its own over a 16px page: it is gone
 * (display:none, opacity:0, off-screen, a zero box that clips …), hidden, under MIN_FONT_PX or a
 * see-through color. Near-white text alone doesn't count (review 6b round 7): whether it reads
 * depends on the background behind it, which a rule MarkOS can't match never tells
 * (`.header h1{color:#fff}` over `.header{background:#222}` is ordinary mail).
 */
function rulesHide(effect: Effect): boolean {
  const s = styleSeen([], effect, { gone: false }, DEFAULT_FONT_PX)
  return s.gone || s.visibility === false || (s.font !== undefined && s.font < MIN_FONT_PX) || s.color === false
}

/** Media a desktop mail app always matches. */
const SCREEN_MEDIA = new Set(['', 'all', 'screen', 'only screen', 'only all'])

/** Block at-rules that hold no rules for elements (`@keyframes x{from{opacity:0}}` hides nothing). */
const NO_ELEMENT_RULES = new Set(['keyframes', '-webkit-keyframes', '-moz-keyframes', '-o-keyframes', 'font-face', 'page', 'counter-style', 'property', 'font-palette-values', 'font-feature-values', 'viewport', '-ms-viewport', '-webkit-viewport'])

/** Whether a media list is one a desktop mail app always matches. */
const screenMedia = (media: string) => SCREEN_MEDIA.has(media.replace(/\s+/g, ' ').trim().toLowerCase())

/**
 * The rules of a message's style elements (`main`, and `cond` for those with a media other than all
 * or screen), or null when the HTML is unreadable: a rule that hides with a subject MarkOS can't
 * match, a declaration over MAX_SHEET_DECL_CHARS, or more text or selectors than the caps. One pass
 * over each text, minding strings, comments and escapes, so it stays linear.
 */
function readSheet(main: readonly string[], cond: readonly string[]): Sheet | null {
  let chars = 0
  for (const t of [...main, ...cond]) chars += t.length
  if (chars > MAX_SHEET_CHARS) return null
  const sheet: Sheet = { main: newIndex(), cond: newIndex() }
  const count = { order: 0, selectors: 0 }
  // Each style element on its own, as a browser reads it (review 6b round 7): an unclosed block or
  // comment in one never swallows the next.
  for (const t of main) if (!readInto(sheet, t, false, count)) return null
  for (const t of cond) if (!readInto(sheet, t, true, count)) return null
  return sheet
}

/** One style text's rules into `sheet`; `condTop` when all of it applies only some of the time. False when the HTML is unreadable. */
function readInto(sheet: Sheet, text: string, condTop: boolean, count: { order: number; selectors: number }): boolean {
  let i = 0
  /** Past a string, comment or escape starting at i, if one does: what was skipped. */
  const skip = (): 'string' | 'odd' | null => {
    const c = text[i]
    if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; return 'odd' }
    if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c && text[i] !== '\n'; i++) if (text[i] === '\\') i++
      i++
      return 'string'
    }
    if (c === '\\') { i += 2; return 'odd' }
    return null
  }
  /** The text up to the next `{` (or `;` too, for an at-rule) outside strings and comments; what stopped it. */
  const prelude = (atRule: boolean): { text: string; stop: string; odd: boolean } => {
    const start = i
    let odd = false
    while (i < text.length) {
      const c = text[i]
      if (c === '{' || (atRule && c === ';')) { const t = text.slice(start, i); i++; return { text: t, stop: c, odd } }
      const skipped = skip()
      if (skipped === 'odd') odd = true
      if (!skipped) i++
    }
    return { text: text.slice(start), stop: '', odd }
  }
  /** A block's text up to its matching `}`; nested when it holds a block of its own. */
  const block = (): { text: string; nested: boolean } => {
    const start = i
    let depth = 1
    let nested = false
    while (i < text.length) {
      const c = text[i]
      if (c === '{') { depth++; nested = true; i++; continue }
      if (c === '}' && --depth === 0) { const t = text.slice(start, i); i++; return { text: t, nested } }
      if (!skip()) i++
    }
    return { text: text.slice(start), nested }
  }
  /** One rule: false when it makes the HTML unreadable. `cond`: it applies only some of the time. */
  const rule = (pre: { text: string; odd: boolean }, body: { text: string; nested: boolean }, cond: boolean): boolean => {
    const decls = declarations(body.nested ? body.text.replace(/[{}]/g, ';') : body.text)
    for (const list of decls.values()) for (const d of list) if (d.value.length > MAX_SHEET_DECL_CHARS) return false
    // Worked out once here (review 6b round 7): matching an element never reads the CSS text again.
    const effect = effectOf(decls)
    const hides = rulesHide(effect)
    // A block inside a rule (CSS nesting) is never matched: unreadable if anything in it hides.
    if (body.nested) return !hides
    // A rule that applies only some of the time matters only when it hides.
    if (cond && !hides) return true
    const raw = pre.text.replace(/<!--|-->/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
    if (!raw) return true
    // Cut at the commas outside brackets, parentheses and quotes (`.c:is(.a, .b) .d` is one selector).
    const list = (splitTop(raw, c => c === ',') ?? [raw]).map(x => x.trim())
    count.selectors += list.length
    if (count.selectors > MAX_SHEET_SELECTORS) return false
    const weight = 1 + effect.size
    for (const one of list) {
      // A comment or an escape in a selector: never matched (`.a\.b` is one class, not two).
      const sel = pre.odd ? null : compound(one)
      if (sel) { addRule(cond ? sheet.cond : sheet.main, { sel, effect, order: count.order++, weight }); continue }
      if (onlyOnAction(one) || !hides) continue
      if (pre.odd) return false
      // Review 6b round 8: a hiding rule MarkOS can't fully match hides what its subject (the last
      // compound) matches, wherever it is; one whose subject it can't match makes the HTML unreadable.
      const subject = subjectOf(one)
      if (subject !== null && onlyOnAction(subject)) continue
      const target = subject === null ? null : compound(subject)
      if (!target) return false
      addRule(sheet.cond, { sel: target, effect, order: count.order++, weight })
    }
    return true
  }
  const list = (end: number, depth: number, cond: boolean): boolean => {
    while (i < end) {
      const c = text[i]
      if (/\s/.test(c)) { i++; continue }
      if (text.startsWith('<!--', i)) { i += 4; continue }
      if (text.startsWith('-->', i)) { i += 3; continue }
      if (c === '@') {
        i++
        const name = /^[a-z-]*/i.exec(text.slice(i, i + 40))![0].toLowerCase()
        i += name.length
        const pre = prelude(true)
        if (pre.stop !== '{') continue
        const start = i
        const body = block()
        if (NO_ELEMENT_RULES.has(name)) continue
        // Past four deep, a block isn't read rule by rule: unreadable when anything in it would hide.
        if (depth >= 4) {
          if (rulesHide(effectOf(declarations(body.text.replace(/[{}]/g, ';'))))) return false
          continue
        }
        const applies = !cond && name === 'media' && !pre.odd && screenMedia(pre.text)
        const after = i
        i = start
        if (!list(start + body.text.length, depth + 1, !applies)) return false
        i = after
        continue
      }
      const pre = prelude(false)
      if (pre.stop !== '{') return true
      if (!rule(pre, block(), cond)) return false
    }
    return true
  }
  return list(text.length, 0, condTop)
}

/** The text of each style element a mail app applies (not one inside a template), in order: `main`, and `cond` for those whose media is other than all or screen. */
function styleText(doc: DefaultTreeAdapterMap['document']): { main: string[]; cond: string[] } {
  const main: string[] = []
  const cond: string[] = []
  const stack: Node[] = [doc]
  while (stack.length) {
    const n = stack.pop()!
    if ('tagName' in n && (n as Element).tagName === 'style') {
      const el = n as Element
      const media = el.attrs.find(a => a.name === 'media')?.value
      let text = ''
      for (const c of el.childNodes) if (c.nodeName === '#text') text += (c as DefaultTreeAdapterMap['textNode']).value
      ;(media === undefined || screenMedia(media) ? main : cond).push(text)
      continue
    }
    const kids = 'childNodes' in n ? n.childNodes : []
    for (let k = kids.length - 1; k >= 0; k--) stack.push(kids[k])
  }
  return { main, cond }
}

/**
 * What the rules an element matches do, in source order; `budget` counts the checks made. Null when
 * it matches a rule of `sheet.cond` (one that hides only some of the time, or the subject of a hiding
 * rule MarkOS can't fully match): the element is hidden, whatever its own style says (review 6b round 8).
 */
function matching(sheet: Sheet, el: Element, budget: { left: number }): Effect[] | null {
  if (!sheet.main.size && !sheet.cond.size) return []
  const attrs = new Map(el.attrs.map(a => [a.name, a.value.toLowerCase()]))
  // Every class (review 6b round 7: 64 filler classes before the one that hides once hid it from MarkOS); the budget bounds the cost.
  const classes = new Set((attrs.get('class') ?? '').split(/[ \t\n\f\r]+/).filter(Boolean))
  const id = attrs.get('id')
  const hits = (ix: Index): Rule[] => {
    if (!ix.size) return []
    const candidates: Rule[] = [...ix.any, ...(ix.byTag.get(el.tagName) ?? []), ...(id ? ix.byId.get(id) ?? [] : [])]
    for (const c of classes) candidates.push(...(ix.byClass.get(c) ?? []))
    for (const a of attrs.keys()) candidates.push(...(ix.byAttr.get(a) ?? []))
    // Each check, and each property a match brings to the element, counts.
    if ((budget.left -= candidates.length) < 0) throw new Unreadable()
    const out = candidates.filter(({ sel }) => (!sel.tag || sel.tag === el.tagName) && sel.ids.every(x => x === id) && sel.classes.every(x => classes.has(x))
      && sel.attrs.every(a => attrs.has(a.name) && (a.value === undefined || attrs.get(a.name) === a.value)))
    for (const h of out) if ((budget.left -= h.weight) < 0) throw new Unreadable()
    return out
  }
  if (hits(sheet.cond).length) return null
  return hits(sheet.main).sort((a, b) => a.order - b.order).map(r => r.effect)
}

/** The most elements a message may make, by how many tags it has: a few per tag. */
const nodeBudget = (html: string) => {
  let tags = 0
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) tags++
  return 8 * tags + 1000
}

class TooManyNodes extends Error {}

/** The document parse5 makes of a message, with scripts on or off; null when it makes far more elements than it has tags. */
function parsed(html: string, scripting: boolean): DefaultTreeAdapterMap['document'] | null {
  let left = nodeBudget(html)
  const treeAdapter = {
    ...defaultTreeAdapter,
    createElement(...args: Parameters<typeof defaultTreeAdapter.createElement>) {
      if (--left < 0) throw new TooManyNodes()
      return defaultTreeAdapter.createElement(...args)
    },
  }
  try {
    return parse(html, { scriptingEnabled: scripting, treeAdapter })
  } catch (err) {
    if (err instanceof TooManyNodes) return null
    throw err
  }
}

/** The text of what shows in a document, before cleaning: an iterative walk (no recursion, so depth costs nothing). `noNoscript` leaves every noscript out; `sheet` holds the style-block rules. */
function shownText(doc: DefaultTreeAdapterMap['document'], noNoscript: boolean, sheet: Sheet): string {
  const budget = { left: MAX_MATCH_CHECKS }
  const out: string[] = []
  interface Inherited { visibility: boolean; font: number; color: boolean; white: boolean; dark: boolean }
  type Step = { node: Node; on: Inherited } | { end: string }
  const stack: Step[] = [{ node: doc, on: { visibility: true, font: DEFAULT_FONT_PX, color: true, white: false, dark: false } }]
  const reads = (on: Inherited) => on.visibility && on.font >= MIN_FONT_PX && on.color && !(on.white && !on.dark)
  const children = (n: Node): Node[] => ('childNodes' in n ? n.childNodes : [])
  while (stack.length) {
    const step = stack.pop()!
    if ('end' in step) { out.push(step.end); continue }
    const { node, on } = step
    if (node.nodeName === '#text') {
      if (reads(on)) out.push((node as DefaultTreeAdapterMap['textNode']).value)
      continue
    }
    if (node.nodeName === '#comment' || node.nodeName === '#documentType') continue
    let next = on
    let kids = children(node)
    if ('tagName' in node) {
      const el = node as Element
      if (NEVER_SHOWN.has(el.tagName) || (noNoscript && el.tagName === 'noscript')) continue
      const matched = matching(sheet, el, budget)
      if (!matched) continue
      const s = seen(el, on.font, matched)
      if (s.gone) continue
      next = { visibility: s.visibility ?? on.visibility, font: s.font ?? on.font, color: s.color ?? on.color, white: s.white ?? on.white, dark: s.dark ?? on.dark }
      const shows = reads(next)
      if (el.tagName === 'br') { out.push('\n'); continue }
      // An image's alt text is what a reader without images sees; nothing else of it is kept.
      if (el.tagName === 'img') {
        const alt = el.attrs.find(a => a.name === 'alt')?.value
        if (alt && shows) out.push(` ${alt} `)
        continue
      }
      // A closed details shows only its summary.
      if (el.tagName === 'details' && !el.attrs.some(a => a.name === 'open')) {
        const summary = kids.find(k => 'tagName' in k && (k as Element).tagName === 'summary')
        kids = summary ? [summary] : []
      }
      const edge = BLOCK.has(el.tagName) ? '\n' : CELL.has(el.tagName) ? ' ' : ''
      if (edge) { out.push(edge); stack.push({ end: edge }) }
    }
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], on: next })
  }
  return out.join('')
}

/**
 * The visible text of an HTML message, as a mail app shows it: parse5 parses it with scripts off
 * (so a noscript's content is markup, shown), then the walk keeps the text of what shows. An
 * element that is never shown or hides hides everything inside it; visibility, font size and color
 * are inherited, and a child may show again with its own. A message that makes far more elements
 * than it has tags (formatting reopened around every paragraph, which grows with the square of the
 * text) shows nothing here. So does one with a noscript whose text outside its noscripts differs
 * with scripts on (review 6b round 5): a browser with scripts on reads a noscript as raw text, so
 * `<div hidden><noscript></div></noscript>INJECT` hides INJECT there and shows it in a mail app; such
 * a message is unreadable here (the plain part is used, else it is set aside), never half-read.
 */
export function visibleText(html: string): string {
  const doc = parsed(html, false)
  if (!doc) return ''
  // The style blocks a mail app applies (review 6b round 6): one that can't be read makes the HTML unreadable.
  const styles = styleText(doc)
  const sheet = readSheet(styles.main, styles.cond)
  if (!sheet) return ''
  try {
    return walkText(html, doc, sheet)
  } catch (err) {
    if (err instanceof Unreadable) return ''
    throw err
  }
}

function walkText(html: string, doc: DefaultTreeAdapterMap['document'], sheet: Sheet): string {
  if (/<noscript/i.test(html)) {
    const withScripts = parsed(html, true)
    if (!withScripts) return ''
    const outside = (d: DefaultTreeAdapterMap['document']) => shownText(d, true, sheet).replace(/\s+/g, '')
    if (outside(doc) !== outside(withScripts)) return ''
  }
  // Runs of space squashed and the text cut before it is cleaned (NFKC can make text 18 times
  // longer): only the first MAX_MESSAGE_CHARS are kept anyway.
  const squashed = shownText(doc, false, sheet).replace(/[ \t\n\r\f\v\u00a0]{2,}/g, m => {
    const breaks = (m.replace(/\r\n/g, '\n').match(/[\r\n]/g) ?? []).length
    return breaks >= 2 ? '\n\n' : breaks ? '\n' : ' '
  })
  return plainText(squashed.slice(0, 4 * MAX_MESSAGE_CHARS))
}

/** The most characters a kept subject has. */
export const MAX_SUBJECT_CHARS = 300
/** A subject as kept: cut before it is cleaned (review 6b round 4: NFKC can make one 18 times longer), one line, cleaned, cut. */
export const subjectText = (raw: string) => plainText(raw.slice(0, MAX_SUBJECT_CHARS).replace(/[\r\n]+/g, ' ')).slice(0, MAX_SUBJECT_CHARS)

/** Fewer letters and digits than this in what the HTML shows is "almost nothing" (review 6b round 5). */
export const MIN_HTML_CHARS = 5
const wordChars = (s: string) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length

/**
 * The message text Support works from: HTML made visible text, cleaned and cut. HTML that shows
 * almost nothing (fewer than MIN_HTML_CHARS letters and digits) gives way to the plain-text part
 * when that has more (review 6b round 5); with no HTML, the plain part.
 */
export function messageText(parts: { text?: string | null; html?: string | null }): string {
  const plain = () => plainText(parts.text ?? '')
  if (!(parts.html && parts.html.trim())) return plain().slice(0, MAX_MESSAGE_CHARS)
  const html = visibleText(parts.html)
  if (wordChars(html) < MIN_HTML_CHARS) {
    const text = plain()
    if (wordChars(text) > wordChars(html)) return text.slice(0, MAX_MESSAGE_CHARS)
  }
  return html.slice(0, MAX_MESSAGE_CHARS)
}

/** Headers that mark bulk or automatic mail, by name (lower case) to value. */
export type MailHeaders = Record<string, string | undefined>

const NO_REPLY = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]daemon|postmaster|bounces?|notifications?|alerts?|newsletter)([+@._-]|$)/i

/** Newsletter or automatic mail (set aside, never triaged). */
export function isBulk(headers: MailHeaders, from: string): boolean {
  const h = (k: string) => (headers[k] ?? '').toLowerCase().trim()
  if (h('list-unsubscribe') || h('list-id')) return true
  if (/^(bulk|list|junk|auto_reply)$/.test(h('precedence'))) return true
  const auto = h('auto-submitted')
  if (auto && auto !== 'no') return true
  if (h('x-auto-response-suppress') && /all|oof|autoreply/i.test(h('x-auto-response-suppress'))) return true
  return NO_REPLY.test(from.split('@')[0] ?? '')
}

export const SET_ASIDE_BULK = 'newsletter or automatic'
/** Inbox mail the server had before you pressed Connect (review 6b): kept, not sorted, not counted as waiting. */
export const SET_ASIDE_BEFORE = 'from before you connected'
/** A message whose HTML shows no text a person could read (review 6b round 4): kept, never dropped, never sorted. */
export const SET_ASIDE_UNREADABLE = 'couldn’t read its text — open it in your inbox'
/** A message whose text isn't here (backups never hold it, so a restore brings messages back without it). */
export const SET_ASIDE_NO_TEXT = 'its text isn’t kept in backups'
/** Triage failed this many times on one message: it is set aside with why, and the queue moves on. */
export const MAX_TRIAGE_ATTEMPTS = 3
export const SET_ASIDE_FAILED = 'Support couldn’t sort it after 3 tries'
/** A message the inbox reader couldn't keep on 3 reads (review 6b round 2): set aside so it never stops the reader. */
export const SET_ASIDE_UNKEPT = 'MarkOS couldn’t keep this message after 3 reads: read it in your inbox'
/** A message with no sender address MarkOS can read (review 6b round 5): kept with no text, never dropped. */
export const SET_ASIDE_NO_SENDER = 'it has no sender address MarkOS could read: read it in your inbox'
/** A message the mail parser couldn't read at all (review 6b round 5): kept with no text, never dropped. */
export const SET_ASIDE_UNPARSED = 'MarkOS couldn’t read this message: read it in your inbox'
/** The same sender in the same thread within a day (review 6b round 5): kept with its text, set aside, never dropped. */
export const SET_ASIDE_FOLLOW_UP = 'a follow-up to an earlier message'
/** Set-aside reasons whose message has no text kept: Sort by hand can't sort them, and says why. */
export const NO_TEXT_REASONS: readonly string[] = [SET_ASIDE_UNREADABLE, SET_ASIDE_UNKEPT, SET_ASIDE_NO_SENDER, SET_ASIDE_UNPARSED]
export const WAITING_SENDER = 'this sender’s 3 for today are done'

/** How many messages one sender may have triaged a day (D75). */
export const PER_SENDER_DAY = 3
/** Triage a day: 5 on a model on this computer, 20 otherwise (D75, tune). */
export const dailyCap = (local: boolean) => (local ? 5 : 20)

/** C0 and C1 controls and DEL (a NUL makes the database refuse the row), and lone surrogates. */
const CONTROLS = /[\u0000-\u001F\u007F-\u009F]/g
/** A header value with every control character and lone surrogate removed (review 6b round 2). */
export const withoutControls = (s: string) => s.replace(CONTROLS, '').replace(LONE_SURROGATE, '')

/** The most bytes a header-made key (Message-ID, thread) keeps as it is: the index on it holds about 2,700. */
export const MAX_KEY_BYTES = 400

/**
 * A Message-ID, References id or thread key as the database keeps it (review 6b round 2): no
 * control characters (a NUL, even one MIME-encoded, made the insert fail and wedged the inbox),
 * and at most MAX_KEY_BYTES; a longer one becomes its first 64 characters and a SHA-256 of the
 * whole, so the same header always makes the same key and two long ones never collide. Null when
 * nothing is left.
 */
export function headerKey(value: string | null | undefined): string | null {
  const clean = withoutControls(value ?? '').trim()
  if (!clean) return null
  if (Buffer.byteLength(clean, 'utf8') <= MAX_KEY_BYTES) return clean
  return `${Array.from(clean).slice(0, 64).join('')}#sha256:${createHash('sha256').update(clean, 'utf8').digest('hex')}`
}

/** An email address, lower case, from "Name <a@b>" or "a@b"; null when there's none. */
export function addressOf(raw: string): string | null {
  const from = withoutControls(raw)
  // Bounded parts (64 before the @, 253 after), so a long header can't make the match quadratic.
  // A top-level name may be Unicode (рф) or punycode (xn--p1ai), review 6b round 5: never cut at "xn".
  // The part before the @ starts where the address starts (review 6b round 6): one longer than 64 is
  // no address, never its last 64 characters (another person's address).
  const m = from.match(/<([^<>\s@]{1,64}@[^<>\s@]{1,253})>/) ?? from.match(/(?<![^\s<>"@])([^\s<>"@]{1,64}@[^\s<>"@]{1,253}\.(?:xn--[a-z0-9-]{1,59}|\p{L}{2,63}))(?![\p{L}\p{N}-])/iu)
  return m ? m[1].toLowerCase() : null
}

/** A thread key: the first References id, else In-Reply-To, else the message's own id, else the subject without Re:/Fwd:. */
export function threadKeyOf(h: { references?: string | null; inReplyTo?: string | null; messageId?: string | null; subject?: string | null }): string {
  // Each made safe for the database first (headerKey): no control character, a bounded size.
  const first = (s?: string | null) => headerKey(withoutControls(s ?? '').match(/<[^<>]+>/)?.[0])
  return first(h.references) ?? first(h.inReplyTo) ?? first(h.messageId)
    ?? headerKey(withoutControls(h.subject ?? '').replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, '').trim().toLowerCase().slice(0, 200)) ?? ''
}
