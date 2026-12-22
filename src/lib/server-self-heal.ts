/** Node-only restore scheduler; never imported into the Edge bundle. */
export function scheduleSelfHeal() {
  const timer = setTimeout(async () => {
    try {
      const [{ spawn }, fs, path] = await Promise.all([
        import("node:child_process"),
        import("node:fs"),
        import("node:path"),
      ]);
      const root = process.cwd();
      const script = path.join(root, "scripts", "self-heal-assets.mjs");
      // Standalone bundles without the scripts/ toolchain simply skip restoration.
      if (!fs.existsSync(script)) return;
      fs.mkdirSync(path.join(root, "data"), { recursive: true });
      const out = fs.openSync(path.join(root, "data", "self-heal.out.log"), "a");
      const child = spawn(process.execPath, [script], {
        cwd: root,
        detached: true,
        stdio: ["ignore", out, out],
        env: { ...process.env, WATCHNAV_SKIP_DB_SEED: "1" },
      });
      child.unref();
      try {
        const os = await import("node:os");
        if (child.pid) os.setPriority(child.pid, 10);
      } catch {
        /* priority is advisory */
      }
      console.log(`[watchnav] self-heal restorer scheduled (pid ${child.pid ?? "?"}); log: data/self-heal-log.jsonl`);
    } catch (err) {
      console.error("[watchnav] self-heal restorer could not start", err);
    }
  }, 20_000);
  timer.unref?.();
}
