import SiteChrome from "@/components/SiteChrome";

/**
 * Pages that are one screen-sized view (/nexus): the site chrome without a
 * footer, filling the screen exactly, so the document never scrolls and the
 * view's own controls stay where they are drawn. See SiteChrome `fill`.
 */
export default function ViewerLayout({ children }: { children: React.ReactNode }) {
  return <SiteChrome fill>{children}</SiteChrome>;
}
