import * as prismaMod from '@/lib/prisma';

function getPrisma() {
  return prismaMod.prisma ?? prismaMod.default;
}

/**
 * Resolve the handle to show for a block's owner: the `BlockProfile.handle`
 * for `blockHeight` whose `walletAddress` equals `ownerWallet`, else
 * `userHandle`.
 *
 * Read-only (one query). Copies the `BlockProfile` query shape and ordering
 * used by `/api/v1/profiles/by-block/[height]`. On any query error, falls back
 * to `userHandle` and never throws.
 */
export async function resolveBlockOwnerHandle(
  blockHeight: number,
  ownerWallet: string | null | undefined,
  userHandle: string | null = null,
): Promise<string | null> {
  if (!ownerWallet) return userHandle;

  try {
    const db = getPrisma();
    const profiles = await db.blockProfile.findMany({
      where: { blockHeight, walletAddress: ownerWallet },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      select: { walletAddress: true, handle: true },
    });

    if (!Array.isArray(profiles)) return userHandle;

    const match = profiles.find(
      (p) =>
        p.walletAddress === ownerWallet &&
        typeof p.handle === 'string' &&
        p.handle.trim().length > 0,
    );

    return match ? match.handle : userHandle;
  } catch {
    return userHandle;
  }
}

export interface BlockOwnerRecord {
  walletAddress: string | null;
  handle: string | null;
}

export type BlockOwnerWithIdentity<T extends BlockOwnerRecord> = Omit<T, 'handle'> & {
  handle: string | null;
  accountHandle: string | null;
};

/**
 * Enrich a `block.owner` object for public block API responses: `handle`
 * prefers the block-scoped `BlockProfile` handle for `(blockHeight,
 * owner.walletAddress)` while `accountHandle` preserves the global
 * `User.handle`.
 */
export async function resolveBlockOwnerIdentity<T extends BlockOwnerRecord>(
  blockHeight: number,
  owner: T,
): Promise<BlockOwnerWithIdentity<T>> {
  const accountHandle = owner.handle ?? null;
  const handle = await resolveBlockOwnerHandle(blockHeight, owner.walletAddress, accountHandle);
  return {
    ...owner,
    handle,
    accountHandle,
  };
}
