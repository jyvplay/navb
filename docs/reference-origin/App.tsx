import { useEffect } from 'react';
import { App as ReferenceApp } from './reference/App';

export default function App() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    if (!import.meta.env.PROD) return;
    const onLoad = () => {
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
        // Loaded page remains usable; offline relaunch is not guaranteed on failure.
      });
    };
    if (document.readyState === 'complete') onLoad();
    else window.addEventListener('load', onLoad, { once: true });
    return () => window.removeEventListener('load', onLoad);
  }, []);

  return <ReferenceApp />;
}
