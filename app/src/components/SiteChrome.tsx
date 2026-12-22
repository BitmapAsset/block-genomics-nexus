import Header from "@/components/Header";
import Footer from "@/components/Footer";
import NotificationBanner from "@/components/NotificationBanner";
import ErrorBoundary from "@/components/ErrorBoundary";
import PageTransition from "@/components/PageTransition";
import BottomTabBar from "@/components/pwa/BottomTabBar";
import InstallPrompt from "@/components/pwa/InstallPrompt";
import { getFooterStats } from "@/lib/footer-stats";

/**
 * The header, footer and mobile tab bar of every page except the landing.
 *
 * Chosen by the route tree on the server: the `(site)` group's layout and the
 * root not-found render this, the `(landing)` group renders its own. It used to
 * be a client-side `usePathname() === "/"` switch in the root layout, which
 * rendered this chrome on `/` whenever the server saw another pathname (the
 * landing's ISR regeneration in production) and then threw a hydration error.
 *
 * `fill` is for pages that are one screen-sized view (the `(viewer)` group:
 * /nexus). The header and the page fill the screen exactly and nothing follows
 * them, so the document has nothing to scroll: no footer, and no bottom padding
 * for the phone tab bar (the tab bar lies over the view's bottom edge, which the
 * view keeps clear itself). The page fills `<main>` with `absolute inset-0`.
 * Before, /nexus sized itself to `100dvh - 4rem` inside the normal chrome: the
 * header is 4rem plus its 1 px border, the phone padding added 4rem and the
 * desktop footer its whole height, so a small scroll slid the view's own
 * controls under the sticky header (phone) or under the footer (desktop).
 */
export default async function SiteChrome({ children, fill = false }: { children: React.ReactNode; fill?: boolean }) {
  if (fill) {
    return (
      <>
        <div data-site-fill className="flex h-dvh flex-col">
          <Header />
          <NotificationBanner />
          <main className="relative min-h-0 flex-1">
            <ErrorBoundary>
              <PageTransition>{children}</PageTransition>
            </ErrorBoundary>
          </main>
        </div>
        <BottomTabBar />
        <InstallPrompt />
      </>
    );
  }
  // Footer counters in the server HTML (cached; null → "—" until the client fetch).
  const footerStats = await getFooterStats();
  return (
    <>
      <Header />
      <NotificationBanner />
      <main className="flex-1 pb-16 md:pb-0">
        <ErrorBoundary>
          <PageTransition>{children}</PageTransition>
        </ErrorBoundary>
      </main>
      <Footer className="hidden md:block" initialStats={footerStats} />
      <BottomTabBar />
      <InstallPrompt />
    </>
  );
}
