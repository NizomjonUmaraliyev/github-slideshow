// Daily "sync sheet": month tabs saved as Sheets API JSON (get_values A1:L80, one file per tab) → bot_settings.profit_sheet.
// Usage: tsx tools/profit-sync.ts <dir of tab JSON files> <prev rows JSON [{tab,row,name,sku}]> <out.json>; then upsert out.json.
// Keeps the SKU links of rows that are still unsold at the same tab/row/name; costs never leave the bot_settings copy.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { buildStats, type SheetRow } from "../fn/_profit.ts";
const dir = process.argv[2], prev = JSON.parse(readFileSync(process.argv[3], "utf8")) as { tab: string; row: string; name: string; sku: string | null }[];
const num = (s?: string) => { if (!s) return null; const t = s.replace(/[$,\s]/g, ""); if (t === "" || isNaN(+t)) return null; return +t; };
const rows: SheetRow[] = []; const expenses: Record<string, { label: string; usd: number }[]> = {};
for (const f of readdirSync(dir).filter((f) => /\.(txt|json)$/.test(f))) {
  const d = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")); const tab = d.range.split("!")[0]; const v: string[][] = d.values;
  const ti = v.findIndex((r) => r[0]?.trim().toUpperCase() === "TOTALS");
  v.slice(1, ti).forEach((r, i) => {
    if (!r[0]?.trim()) return;
    rows.push({ tab, row: i + 2, name: r[0].trim(), buy: num(r[1]), ship: num(r[2]), extra: num(r[3]), cost: num(r[4]), sell: num(r[5]), profit: num(r[6]), status: (r[8] ?? "").trim(), arrival: (r[9] ?? "").trim(), sold: (r[10] ?? "").trim() });
  });
  expenses[tab] = v.slice(ti + 1).filter((r) => r[0]?.trim() && !/total/i.test(r[0])).map((r) => ({ label: r[0].trim(), usd: r.slice(1).map(num).find((x) => x != null) ?? 0 })).filter((e) => e.usd);
}
const NON_LAPTOP = /ipod|galaxy s\d|iphone|watch/i;
const unsold = rows.filter((r) => r.status.toLowerCase() !== "sold" && r.status !== "" && !NON_LAPTOP.test(r.name));
for (const r of unsold) { const p = prev.find((p) => p.tab === r.tab && +p.row === r.row && p.name === r.name); r.sku = p?.sku ?? null; }
const stats = buildStats(rows, expenses, new Date());
const out = { synced_at: new Date().toISOString().replace(/^(\d+)-(\d+)-(\d+)T(\d+:\d+).*/, "$3.$2.$1 $4 UTC"), rows: unsold, stats };
writeFileSync(process.argv[4], JSON.stringify(out));
console.log("rows", unsold.length, "linked", unsold.filter((r) => r.sku).map((r) => `${r.tab}:${r.row}=${r.sku}`).join(" "), "bytes", JSON.stringify(out).length, "recent n", stats.recent.n, "month n", stats.month.n, "families", Object.keys(stats.families).length);
const dropped = prev.filter((p) => !unsold.some((r) => r.tab === p.tab && r.row === +p.row && r.name === p.name)); console.log("no longer unsold:", dropped.map((p) => `${p.tab}:${p.row} ${p.name} ${p.sku ?? ""}`).join(" | "));
const added = unsold.filter((r) => !prev.some((p) => p.tab === r.tab && +p.row === r.row && p.name === r.name)); console.log("new unsold:", added.map((r) => `${r.tab}:${r.row} ${r.name} [${r.status}]`).join(" | "));
