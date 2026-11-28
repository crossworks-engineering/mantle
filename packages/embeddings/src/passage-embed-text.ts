/**
 * The text a passage's vector is made from: the item's title, the
 * passage's heading when it has one, then the passage. The stored text,
 * the keyword index and what the model reads stay the passage alone.
 *
 * Why: a passage of a report whose body never names the vessel or the
 * month ("Shell course 2: minimum measured 9.1 mm") had a vector that knew
 * nothing of the vessel. On NATREF 87% of file passages have no heading, so
 * the title is often the only thing that says what a passage is about.
 *
 * A part is left out when the passage's first line already holds it as
 * whole words (a chunk that starts on its heading line, a page that starts
 * with its title, a table profile headed `# <title> — table profile`). A
 * title inside a longer word ("Log" in "Catalogue") is not held. Each part is held to `PART_MAX_CHARS`, so the text stays well
 * under an embedder's input limit (a passage is at most 2,750 characters).
 * Pure: the same input gives the same text, so the embed cache still works.
 */

/** Most characters of the title, and of the heading, in the embed text. */
export const PART_MAX_CHARS = 200;

export function passageEmbedText(p: {
  title?: string | null;
  headingPath?: string | null;
  text: string;
}): string {
  const firstLine = p.text.split('\n', 1)[0] ?? '';
  const parts: string[] = [];
  for (const raw of [p.title, p.headingPath]) {
    const part = (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, PART_MAX_CHARS);
    if (!part || holdsWords(firstLine, part)) continue;
    if (parts.includes(part)) continue;
    parts.push(part);
  }
  return parts.length > 0 ? `${parts.join('\n')}\n\n${p.text}` : p.text;
}

/** `line` holds `part` with no letter or digit right before or after it
 *  (pure, any case). */
function holdsWords(line: string, part: string): boolean {
  const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu').test(line);
}
