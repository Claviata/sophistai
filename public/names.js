/** Default pseudonyms. A model's own name would tell the others what it is. */
export const SOPHISTS = [
  'Protágoras',
  'Gorgias',
  'Pródico',
  'Hipias',
  'Antifonte',
  'Trasímaco',
  'Critias',
  'Aspasia',
];

/**
 * One free name per newcomer. `taken` should include whoever already spoke in
 * the thread, even if they left: a newcomer with that name would take those
 * words for its own.
 */
export function pickNames(count, taken) {
  const used = new Set([...taken].map((name) => String(name).toLowerCase()));
  const names = SOPHISTS.filter((name) => !used.has(name.toLowerCase()));
  for (let n = 1; names.length < count; n += 1) {
    if (!used.has(`sofista ${n}`)) names.push(`Sofista ${n}`);
  }
  return names.slice(0, count);
}
