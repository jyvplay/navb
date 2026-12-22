"use client";

import dynamic from "next/dynamic";
import { useEffect } from "react";
import { installOfflineMode } from "@/reference/engine/offlineMode";

// Keep the desktop console, map-library views and QR encoder out of the wrist
// entry graph. All navigation tools still use the original shared watch engine.
const WatchInstrument = dynamic(
  () => import("@/reference/components/WatchApp").then((module) => module.WatchApp),
  {
    ssr: false,
    loading: () => (
      <div role="status" className="wrist-boot">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 20 9-17 9 17-9-5z" /></svg>
        <span>WatchNav</span>
        <small>Opening your instrument</small>
      </div>
    ),
  },
);

export default function WristShell() {
  // Keep compact resource limits on tiny Series 6 viewports while letting Watch Ultra
  // and full-bleed testers use the full runtime HUD by default (with 1-tap Simple toggle).
  const isTinyWatch = typeof window !== "undefined" && window.innerWidth <= 240;
  useEffect(() => {
    installOfflineMode();
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const register = () => {
      void navigator.serviceWorker.register("/api/service-worker?entry=wrist", {
        scope: "/", updateViaCache: "none",
      }).catch(() => { /* Viewer may not support offline workers. Never imply it does. */ });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);

  return (
    <main id="root" data-watch-viewport="compact" className="relative h-dvh w-screen overflow-hidden bg-black">
      <WatchInstrument hardwareProfile="FULL_BLEED" compactResources={isTinyWatch} />
    </main>
  );
}
