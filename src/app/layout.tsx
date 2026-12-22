import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./globals.css";
import "./wrist.css";
import "./network.css";

export const metadata: Metadata = {
  title: "WatchNav Studio — Navigation Console",
  description:
    "Watch-sized web navigation with bounded offline OSM regions, topo and route tools. watchOS fullscreen, storage and GPS capabilities require device testing; North America coverage is incomplete.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml", sizes: "any" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  appleWebApp: {
    capable: true,
    title: "WatchNav",
    statusBarStyle: "black-translucent",
  },
  formatDetection: { telephone: false },
  other: {
    // watchOS WebKit: opt out of the automatic "watch adaptation" so the layout renders at native size.
    "disabled-adaptations": "watch",
    "mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  minimumScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#000000",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // The renderer requests only visible imagery; the worker keeps its separate bounded offline starter.
  return (
    <html lang="en" className="dark bg-black text-white">
      <body className="bg-black text-white antialiased selection:bg-amber-500/30 overflow-hidden">{children}</body>
    </html>
  );
}
