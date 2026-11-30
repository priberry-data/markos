// The look rules (design §9 Look), shared by tests that read source and tests that read rendered HTML.

export const LOOK_RULES: Array<{ re: RegExp; why: string }> = [
  { re: /\btext-mk-faint\b/, why: 'mk-faint is below 4.5:1 for text' },
  { re: /\buppercase\b/, why: 'no uppercase labels' },
  { re: /\btext-\[(?:[0-9]|1[01])px\]/, why: 'text is 12px or larger' },
  { re: /\banimate-spin\b/, why: 'a breathing dot, not a spinner' },
  { re: /\btext-mk-accent(?![\w-])/, why: 'mk-accent is below 4.5:1 for text in the dark theme: use mk-accent-soft' },
  { re: /\bfocus:outline-none\b/, why: 'keep the focus ring for keyboard users' },
  { re: /#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?(?:[0-9a-fA-F]{2})?(?![\w-])/, why: 'colours come from the theme tokens' },
]

/** The rules a piece of code or HTML breaks, as "why: match". */
export function lookProblems(text: string): string[] {
  return LOOK_RULES.flatMap(r => {
    const m = text.match(new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g'))
    return m ? m.map(x => `${r.why}: ${x}`) : []
  })
}
