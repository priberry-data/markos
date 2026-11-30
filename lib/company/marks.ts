// The tainted mark. Anything that came from outside the company (a pasted
// customer conversation today; the Ask bar's pasted spans in Phase 1) is
// marked where it lands: tasks, issues and team-room messages. Code, not a
// prompt, keeps marked text out of the lists that feed AI calls able to read
// the founder's files or search the web. The founder still sees everything
// on the Customers page.

export const FROM_CUSTOMER = '[from a customer: see Customers]'

/** The text to show an agent: the row's own words, or a placeholder if marked. */
export function shown(text: string, tainted: boolean | null | undefined): string {
  return tainted ? FROM_CUSTOMER : text
}
