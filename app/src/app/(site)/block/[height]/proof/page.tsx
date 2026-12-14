import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { parseBlockParam } from '@/lib/blockDeepLink';
import { fetchBlockPageData, type BlockPageData } from '@/lib/blockPageData';
import { fetchBlockGuardian } from '@/lib/blockGuardian';
import { isAboveTip } from '@/lib/block-summary';
import { deedStatus } from '../deed-status';
import ProofView from './proof-view';

/**
 * "Check it yourself": every claim the site makes about one block, where it
 * comes from, and how a visitor can check it without trusting this site.
 *
 * Read-only: the same loader as the block page (`fetchBlockPageData`, which
 * never awaits the holder lookup and starts no browser request) and the
 * guardian read. The holder row is only as fresh as the render cache it reads,
 * so the page is rendered per request (no static copy keeps an old "agree")
 * and every holder answer carries the time of its check. Unmined and invalid
 * heights get the 404 of the [height] layout.
 */
export const dynamic = 'force-dynamic';

const getData = cache(async (height: number): Promise<BlockPageData> => fetchBlockPageData(height));

export async function generateMetadata({ params }: { params: Promise<{ height: string }> }): Promise<Metadata> {
  const { height: raw } = await params;
  const height = parseBlockParam(raw);
  if (height === undefined) notFound();
  // Same rule as the block page: metadata resolves before the shell, so a real 404 status is still possible here.
  if (await isAboveTip(height)) notFound();
  return {
    title: `Check block ${height} yourself | Block Genomics`,
    description: `What Block Genomics says about Bitcoin block ${height}, where each claim comes from, and the commands to check it.`,
    alternates: { canonical: `/block/${height}/proof` },
    // Hidden from search engines until the page is switched on for everyone.
    ...(process.env.NEXT_PUBLIC_PROOF_PAGE === '1' ? {} : { robots: { index: false, follow: false } }),
  };
}

export default async function ProofPage({ params }: { params: Promise<{ height: string }> }) {
  const { height: raw } = await params;
  const height = parseBlockParam(raw);
  if (height === undefined) notFound();
  if (await isAboveTip(height)) notFound();

  const [data, guardian] = await Promise.all([getData(height), fetchBlockGuardian(height)]);
  // The block page's reducer, for every claimed block (the holder row reads its key).
  const status = data.claimed ? deedStatus(data.ownership, Date.now()) : null;
  return <ProofView data={data} guardian={guardian} status={status} />;
}
