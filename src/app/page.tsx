import "./studio.css";
import "./workspace.css";
import "./release.css";
import "./field-finish.css";
import WatchShell from "./WatchShell";

// Static HTML shell: no server data is needed to boot, so the page can be precached by the
// service worker and relaunched offline on the watch.
export const dynamic = "force-static";

export default function HomePage() {
  return <WatchShell />;
}
