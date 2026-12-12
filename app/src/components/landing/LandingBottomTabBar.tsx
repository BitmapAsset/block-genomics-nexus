"use client";

import Link from "next/link";

/**
 * This bar is rendered only by (landing)/layout.tsx, i.e. only on "/", so Home is
 * always the active tab. It is deliberately not read from usePathname(): when
 * Next regenerates "/" (ISR, the layout's 5-minute revalidate) the server render
 * sees the pathname "/index", so the regenerated HTML had Home inactive while the
 * browser at "/" rendered it active with an extra indicator <span> (React #418).
 */
const ACTIVE_HREF = "/";

const tabs = [
  {
    href: "/",
    label: "Home",
    icon: (active: boolean) => (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? 2.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
        <polyline points="9 22 9 12 15 12 15 22" />
      </svg>
    ),
  },
  {
    href: "/explore",
    label: "Explore",
    icon: (active: boolean) => (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? 2.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="8" />
        <path d="M21 21l-4.35-4.35" />
      </svg>
    ),
  },
  {
    href: "/nexus",
    label: "Nexus",
    icon: (active: boolean) => (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? 2.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    ),
    glow: true,
  },
  {
    href: "/profile",
    label: "Profile",
    icon: (active: boolean) => (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? 2.5 : 1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
        <circle cx="12" cy="7" r="4" />
      </svg>
    ),
  },
];

export default function LandingBottomTabBar() {
  const isActive = (href: string) => href === ACTIVE_HREF;

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-bg-primary/90 backdrop-blur-xl md:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <div className="flex items-center justify-around px-2 py-1">
        {tabs.map((tab) => {
          const active = isActive(tab.href);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={`relative flex flex-col items-center gap-0.5 px-3 py-2 text-[10px] font-medium transition-colors ${
                active
                  ? tab.glow
                    ? "text-accent-cyan"
                    : "text-bitcoin"
                  : "text-text-secondary"
              }`}
            >
              {/* Active indicator dot */}
              {active && (
                <span className="absolute -top-1 left-1/2 h-0.5 w-6 -translate-x-1/2 rounded-full bg-current" />
              )}
              {tab.icon(active)}
              <span>{tab.label}</span>
              {/* Nexus glow effect */}
              {tab.glow && active && (
                <span className="absolute inset-0 -z-10 rounded-lg bg-accent-cyan/5" />
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
