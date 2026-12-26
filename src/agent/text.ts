/** Text helpers shared by the parsers. Regex \b only knows ASCII, so word edges are spelled out for Hindi and Tamil. */

const EDGE_LEFT = '(?<![\\p{L}\\p{M}\\p{N}])';
const EDGE_RIGHT = '(?![\\p{L}\\p{M}\\p{N}])';

const dropNukta = (s: string) => s.normalize('NFD').replace(/\u093C/g, '').normalize('NFC');

/** Matches any of the alternatives as whole words. Patterns get the same nukta treatment as the text. */
export const words = (alternatives: string) => new RegExp(`${EDGE_LEFT}(?:${dropNukta(alternatives)})${EDGE_RIGHT}`, 'iu');
/**
 * Matches at the start of a word. Tamil adds endings to words (மாலை, மாலையில்), and a final
 * consonant loses its dot when it does (ஆன்லைன், ஆன்லைனில்), so that dot is dropped here.
 */
export const stems = (alternatives: string) =>
  new RegExp(`${EDGE_LEFT}(?:${dropNukta(alternatives).replace(/\u0BCD(?=\||$)/g, '')})`, 'iu');
export const either = (...patterns: RegExp[]) => new RegExp(patterns.map((p) => p.source).join('|'), 'iu');

/** For matching: `clean` plus no Hindi nukta dots, which people type inconsistently (फ़ोन, फोन). */
export const normalise = (text: string) => dropNukta(clean(text));

/** Same characters the customer typed, in one encoding, with ASCII digits and plain quotes and spaces. */
export function clean(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/[\u0BE6-\u0BEF]/g, (d) => String(d.charCodeAt(0) - 0x0be6))
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
