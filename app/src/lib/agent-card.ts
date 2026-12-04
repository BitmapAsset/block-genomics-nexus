/** Public facts for an agent's share card (/og/agent/{handle}). Handle must already be normalized. */
import prisma from '@/lib/prisma';

export interface AgentCardFacts {
  handle: string;
  displayName: string | null;
  anchorBlock: number | null;
  verified: boolean;
}

/** Public facts for the card, or null when no profile or user holds the handle. */
export async function readAgentCardFacts(handle: string): Promise<AgentCardFacts | null> {
  const profile = await prisma.blockProfile.findUnique({
    where: { handle },
    select: { handle: true, displayName: true, blockHeight: true, verified: true },
  });
  if (profile) {
    return {
      handle: profile.handle ?? handle,
      displayName: profile.displayName ?? null,
      anchorBlock: profile.blockHeight ?? null,
      verified: Boolean(profile.verified),
    };
  }
  const user = await prisma.user.findUnique({
    where: { handle },
    select: { handle: true, displayName: true, anchorBlock: true, verified: true },
  });
  if (!user) return null;
  return {
    handle: user.handle ?? handle,
    displayName: user.displayName ?? null,
    anchorBlock: user.anchorBlock ?? null,
    verified: Boolean(user.verified),
  };
}
