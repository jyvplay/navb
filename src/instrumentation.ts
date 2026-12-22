/** Background verified database seed and optional missing-file restoration. */
export async function register() {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.WATCHNAV_SKIP_DB_SEED !== "1") {
    const { ensureDatabase } = await import("./db/bootstrap");
    void ensureDatabase().then(r => {
      console.log(`[watchnav] seed ${r.status}: ${r.regionsSeeded.length} updated, ${r.regionsSkipped.length} unchanged, ${r.tigerCounties} counties`);
      if (r.error) console.error("[watchnav] seed", r.error);
    }).catch(e => console.error("[watchnav] seed failed", e));
    if (process.env.WATCHNAV_AUTO_RESTORE !== "0") {
      const { scheduleSelfHeal } = await import("./lib/server-self-heal");
      scheduleSelfHeal();
    }
  }
}
