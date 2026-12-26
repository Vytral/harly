/** How far down the editor column a section counts as the one being read. */
const READING_LINE = 0.25;

/**
 * The job editor step to mark as current for a scroll position. The last
 * section can be too short to ever reach the reading line, so the end of the
 * column always belongs to it: that step holds the Publish button.
 *
 * `top` is each section's offset from the top of the visible column, in order.
 */
export function activeSectionAt(input: {
  sections: readonly { key: string; top: number }[];
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): string | null {
  const { sections, scrollTop, clientHeight, scrollHeight } = input;
  if (sections.length === 0) return null;
  const atEnd = scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2;
  if (atEnd) return sections[sections.length - 1]!.key;
  const line = clientHeight * READING_LINE;
  let active = sections[0]!.key;
  for (const section of sections) {
    if (section.top <= line) active = section.key;
  }
  return active;
}
