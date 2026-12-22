"use client";
import { installOfflineMode } from '@/reference/engine/offlineMode';

import dynamic from "next/dynamic";
import { useEffect } from "react";

// The reference app touches window, localStorage, IndexedDB, canvas and geolocation during module
// initialisation, so it is rendered client-side only (identical to the origin Vite SPA).
const ReferenceApp = dynamic(() => import("@/reference/App").then((m) => m.App), {
  ssr: false,
  loading: () => (
    <div className="grid h-full w-full place-items-center bg-black text-[11px] font-semibold tracking-wide text-slate-400">
      AdvOSM WatchNav…
    </div>
  ),
});

export default function WatchShell() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") return;
    const onLoad = () => {
      (installOfflineMode(), navigator.serviceWorker).register("/api/service-worker", { scope:"/",updateViaCache: "none" }).catch(() => {
        // Loaded page remains usable; offline relaunch is not guaranteed on failure.
      });
    };
    if (document.readyState === "complete") onLoad();
    else window.addEventListener("load", onLoad, { once: true });
    return () => window.removeEventListener("load", onLoad);
  }, []);

  return (
    <div id="root">
      <ReferenceApp />
    </div>
  );
}
