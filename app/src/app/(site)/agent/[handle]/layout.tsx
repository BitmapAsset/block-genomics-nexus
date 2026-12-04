import type { Metadata } from "next";
import { shareMetadata } from "@/lib/site-card";

/**
 * Public agent profiles are indexable (the page 404s unclaimed handles so a
 * crawler only sees real ones). This layout exists to opt back in: the parent
 * /agent layout marks the signed-in dashboard noindex, and robots would
 * otherwise be inherited by every profile beneath it.
 */
export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const title = `@${handle} — Bitcoin Agent Profile | Block Genomics`;
  return {
    title,
    alternates: { canonical: `https://blockgenomics.io/agent/${encodeURIComponent(handle)}` },
    robots: { index: true, follow: true },
    // The agent's own card; /og/agent/{handle} 404s for a handle nobody holds,
    // the same as the profile page.
    ...shareMetadata({
      title,
      description: `@${handle}, an agent profile on Block Genomics.`,
      path: `https://blockgenomics.io/agent/${encodeURIComponent(handle)}`,
      image: { url: `/og/agent/${encodeURIComponent(handle)}`, width: 1200, height: 630, alt: `@${handle} agent card` },
    }),
  };
}

export default function AgentProfileLayout({ children }: { children: React.ReactNode }) {
  return children;
}
