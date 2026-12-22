/**
 * EIA weekly retail fuel price reference (US average + PADD region). Requires EIA_API_KEY.
 * Without a key this fails closed (503) instead of inventing a price.
 */
export const dynamic = "force-dynamic";

const SERIES_GRADE: Record<string, string> = { REGULAR: "EPMR", MIDGRADE: "EPMM", PREMIUM: "EPMP", DIESEL: "EPD2D" };
const PADD_LABEL: Record<string, string> = { R10: "East Coast (PADD 1)", R20: "Midwest (PADD 2)", R30: "Gulf Coast (PADD 3)", R40: "Rocky Mountain (PADD 4)", R50: "West Coast (PADD 5)" };

/** Coarse PADD assignment from coordinates (state borders are approximated by longitude/latitude bands). */
function paddFor(lat: number, lon: number): string {
  if (lon < -114.5 || (lon < -111 && lat < 37 && lat > 31.3)) return "R50"; // CA/OR/WA/NV/AZ/AK/HI
  if (lon < -102 && lat > 37) return "R40"; // MT/ID/WY/UT/CO
  if (lon < -88.5 && lat < 37 && lat > 25) return "R30"; // TX/NM/LA/MS/AL/AR
  if (lon < -80.5 && lat >= 36.5) return "R20"; // Midwest
  return "R10";
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  const lat = Number(u.searchParams.get("lat")), lon = Number(u.searchParams.get("lon"));
  const gradeKey = String(u.searchParams.get("grade") ?? "REGULAR").toUpperCase();
  const grade = SERIES_GRADE[gradeKey] ? gradeKey : "REGULAR";
  const radiusMi = Number(u.searchParams.get("radiusMi")) || undefined;
  const key = process.env.EIA_API_KEY;
  const sourceUrl = "https://www.eia.gov/petroleum/gasdiesel/";
  const base = { grade, radiusMi, sourceUrl, retrievedAt: new Date().toISOString() };
  if (!key) {
    return Response.json(
      { ...base, priceUsdPerGallon: null, weekEnding: null, source: "UNAVAILABLE", note: "Fuel price reference is not configured on this server (EIA_API_KEY missing). No price was checked." },
      { status: 503 },
    );
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Response.json({ error: "lat and lon required" }, { status: 400 });
  const padd = paddFor(lat, lon);
  const prefix = grade === "DIESEL" ? "EMD" : "EMM";
  const seriesUs = `${prefix}_${SERIES_GRADE[grade]}_PTE_NUS_DPG`;
  const seriesPadd = `${prefix}_${SERIES_GRADE[grade]}_PTE_${padd}_DPG`;
  const qs = new URLSearchParams({ api_key: key, frequency: "weekly", "data[0]": "value", "sort[0][column]": "period", "sort[0][direction]": "desc", length: "4" });
  qs.append("facets[series][]", seriesUs);
  qs.append("facets[series][]", seriesPadd);
  try {
    const res = await fetch(`https://api.eia.gov/v2/petroleum/pri/gnd/data/?${qs}`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) throw new Error(`EIA HTTP ${res.status}`);
    const body = (await res.json()) as { response?: { data?: Array<{ period: string; series: string; value: number | string }> } };
    const rows = body.response?.data ?? [];
    const us = rows.find((r) => r.series === seriesUs);
    const reg = rows.find((r) => r.series === seriesPadd);
    const usV = us ? Number(us.value) : null;
    const regV = reg ? Number(reg.value) : null;
    return Response.json({
      ...base,
      regionLabel: PADD_LABEL[padd],
      priceUsdPerGallon: regV ?? usV,
      usAverageUsdPerGallon: usV,
      regionalDeltaUsd: regV !== null && usV !== null ? +(regV - usV).toFixed(3) : null,
      weekEnding: reg?.period ?? us?.period ?? null,
      source: "EIA_WEEKLY_SURVEY",
      note: "EIA weekly survey average for the PADD region (coarse location assignment). Not a station price.",
    });
  } catch (err) {
    return Response.json({ ...base, priceUsdPerGallon: null, weekEnding: null, source: "UNAVAILABLE", note: `EIA request failed: ${String((err as Error).message ?? err)}` }, { status: 502 });
  }
}
