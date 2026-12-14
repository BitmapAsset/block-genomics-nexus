"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState, useCallback, useEffect } from "react";
import dynamic from "next/dynamic";
import WebGLErrorBoundary from "@/components/WebGLErrorBoundary";
import { parseBlockParam } from "@/lib/blockDeepLink";
import BlockParamToast from "@/components/nexus/BlockParamToast";

const NexusMap = dynamic(() => import("@/components/nexus/NexusMap"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center h-full w-full" style={{ background: '#0a0a0f' }}>
      <div className="text-center">
        <div className="text-2xl font-mono font-bold mb-2" style={{ color: '#66ccff' }}>The Nexus</div>
        <div className="text-xs font-mono mb-3" style={{ color: '#64748b' }}>Loading block map...</div>
        <div className="mx-auto w-6 h-6 border-2 border-cyan-500/30 border-t-cyan-400 rounded-full animate-spin" />
      </div>
    </div>
  ),
});

const NexusWarpEntry = dynamic(() => import("@/components/nexus/NexusWarpEntry"), {
  ssr: false,
});

const SESSION_KEY = "nexus_entered";

function NexusContent() {
  const searchParams = useSearchParams();
  const initialBlock = parseBlockParam(searchParams.get('block'));

  // Show warp intro once per session
  const [showWarp, setShowWarp] = useState(false);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const entered = sessionStorage.getItem(SESSION_KEY);
    if (!entered) {
      setShowWarp(true);
    }
    setChecked(true);
  }, []);

  const handleWarpComplete = useCallback(() => {
    sessionStorage.setItem(SESSION_KEY, "1");
    setShowWarp(false);
  }, []);

  // ESC to skip
  useEffect(() => {
    if (!showWarp) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleWarpComplete();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [showWarp, handleWarpComplete]);

  return (
    <>
      {showWarp && <NexusWarpEntry onComplete={handleWarpComplete} />}
      <BlockParamToast raw={searchParams.get('block')} />
      {/* Fills <main> of the (viewer) chrome, which ends at the bottom of the screen (SiteChrome `fill`). */}
      <section
        data-nexus-view
        className="absolute inset-0 overflow-hidden"
        style={{ background: '#0a0a0f' }}
      >
        {checked && (
          <WebGLErrorBoundary
            fallbackMessage="The 3D Nexus map couldn't load. Your browser may not support WebGL, or hardware acceleration may be disabled."
            fallbackHref="/explore"
            fallbackLinkText="Explore blocks instead"
          >
            <NexusMap initialBlock={initialBlock} />
          </WebGLErrorBoundary>
        )}
      </section>
    </>
  );
}

export default function NexusPage() {
  return (
    <Suspense fallback={<div className="absolute inset-0" style={{ background: '#0a0a0f' }} />}>
      <NexusContent />
    </Suspense>
  );
}
