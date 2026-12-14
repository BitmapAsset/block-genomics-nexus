/**
 * The deed card's link to the proof page: off unless the build sets
 * NEXT_PUBLIC_PROOF_PAGE=1 or the URL carries ?proof=1.
 */
export function showProofLink(query: Record<string, string | string[] | undefined> | undefined): boolean {
  if (process.env.NEXT_PUBLIC_PROOF_PAGE === '1') return true;
  const q = query?.proof;
  return q === '1' || (Array.isArray(q) && q.includes('1'));
}
