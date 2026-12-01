// The text a post goes out with (pure): the publisher posts it, and the Checker and code's length
// check read the same text (Slice 5a review), so a draft is judged on what will be posted.

/** The text that goes out: the body, with hashtags if the piece has them and they aren't already in it. */
export function postText(item: { body: string | null; hashtags?: string[] | null }): string {
  const body = (item.body ?? '').trim()
  const tags = (item.hashtags ?? []).map(h => (h.startsWith('#') ? h : `#${h}`)).filter(h => !body.includes(h))
  return tags.length ? `${body}\n\n${tags.join(' ')}` : body
}
