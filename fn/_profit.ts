// Owner-only profit check for the control group's "📈 Foyda" topic.
// The owner sends a product and a selling price ("P1972 290", "1972 290$", "surface laptop 5 16/512 420",
// "P2014 2,9mln") and gets the profit and benchmarks from the costs in his "noutgo" Google Sheet.
// The sheet itself stays private: Claude copies only what this needs into bot_settings.profit_sheet
// (a server-only table) when the owner says "sync sheet" in the project chat and in the daily run.
// Pure functions here (tested offline); the hub does the I/O.

export type SheetRow = {
  tab: string; row: number; name: string; buy: number | null; ship: number | null; extra: number | null;
  cost: number | null; sell: number | null; profit: number | null; status: string; arrival: string; sold: string; sku?: string | null;
};
// stats are computed at sync time from the sold rows (so the stored copy stays small): last 30 days, this month,
// and per model family (see family()).
export type Stats = { recent: { n: number; profit: number; margin: number }; month: { n: number; profit: number; expenses: number }; families: Record<string, { n: number; sell: number; profit: number }> };
export type Sheet = { synced_at: string; rows: SheetRow[]; stats?: Stats; expenses?: Record<string, { label: string; usd: number }[]> };
export type Product = { sku: string; model: string; short_name?: string | null; price_usd?: number | null; price_uzs?: number | null; channel_msg_id?: number | null; category?: string; status?: string };

const r2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => r2(n).toFixed(2).replace(/\.00$/, "");
const som = (n: number) => String(Math.round(n / 1000) * 1000).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const sign = (n: number) => (n >= 0 ? "+" : "−") + money(Math.abs(n)) + "$";
const pct = (n: number) => (Math.round(n * 1000) / 10).toFixed(1) + "%";
const esc = (s: string) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));

// "12.12.2026" → Date (UTC)
export function dmy(s: string): Date | null {
  const m = String(s ?? "").match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : null;
}

// "P1972 290" → { query: "P1972", usd: 290 }; "1972 3,5mln" → so'm converted with the rate.
export function parseAsk(text: string, rate: number): { query: string; usd: number | null } | null {
  let t = String(text ?? "").replace(/^\/foyda(@\w+)?/i, "").replace(/[,]/g, ".").trim();
  if (!t) return null;
  let usd: number | null = null;
  const mln = t.match(/(\d+(?:\.\d+)?)\s*(mln|млн|million)\b/i);
  const ming = t.match(/(\d+(?:\.\d+)?)\s*(ming|минг|k|тыс)\b/i);
  const big = t.match(/(?:^|\s)(\d[\d\s]{5,})\s*(so['ʻ’`]?m|сум|uzs)?\s*$/i);
  const dollars = t.match(/(?:^|\s)\$?\s*(\d{2,5}(?:\.\d{1,2})?)\s*\$?\s*$/);
  if (mln) { usd = (parseFloat(mln[1]) * 1e6) / rate; t = t.replace(mln[0], " "); }
  else if (ming) { usd = (parseFloat(ming[1]) * 1e3) / rate; t = t.replace(ming[0], " "); }
  else if (big && Number(big[1].replace(/\s/g, "")) >= 100000) { usd = Number(big[1].replace(/\s/g, "")) / rate; t = t.replace(big[0], " "); }
  else if (dollars) { usd = parseFloat(dollars[1]); t = t.slice(0, t.length - dollars[0].length); }
  const query = t.replace(/\s+/g, " ").trim();
  if (!query && usd == null) return null;
  return { query, usd: usd == null ? null : r2(usd) };
}

const toks = (s: string) => String(s ?? "").toLowerCase().replace(/surface\s+laptop\s+book/g, "surface book").replace(/[^\p{L}\p{N}/]+/gu, " ").split(" ").filter(Boolean);
// Sheet rows that best match a free-text name (unsold first).
export function searchRows(rows: SheetRow[], q: string): SheetRow[] {
  const qt = toks(q).filter((w) => !["gb", "the", "va"].includes(w));
  if (!qt.length) return [];
  const scored = rows.filter((r) => r.cost).map((r) => {
    const rt = new Set(toks(r.name)); let n = 0;
    for (const w of qt) if (rt.has(w) || [...rt].some((x) => x.length > 3 && (x.startsWith(w) || w.startsWith(x)))) n++;
    return { r, s: n / qt.length + (r.status.toLowerCase() === "sold" ? 0 : 0.01) };
  }).filter((x) => x.s >= 0.6).sort((a, b) => b.s - a.s);
  if (!scored.length) return [];
  const best = scored[0].s;
  return scored.filter((x) => x.s >= best - 0.001).map((x) => x.r);
}

// Same model family for "previous sales" (first 3 meaningful words of the sheet name).
export function family(name: string): string {
  return toks(name).filter((w) => !/^\d+\/\d+/.test(w) && !/^(gb|tb|ssd|silver|black|new|fair|dent|cracked)$/.test(w)).slice(0, 3).join(" ");
}

export type Calc = { row: SheetRow; usd: number; profit: number; margin: number; roi: number };
export function calc(row: SheetRow, usd: number): Calc {
  const cost = row.cost ?? 0, profit = r2(usd - cost);
  return { row, usd, profit, margin: usd ? profit / usd : 0, roi: cost ? profit / cost : 0 };
}

export function benchmarks(sheet: Sheet, row: SheetRow, now = new Date()) {
  if (sheet.stats) {
    const st = sheet.stats, fam = family(row.name), f = st.families[fam], arrived = dmy(row.arrival);
    return {
      recentN: st.recent.n, recentProfit: st.recent.profit, recentMargin: st.recent.margin,
      sameN: f?.n ?? 0, sameProfit: f?.profit ?? 0, sameSell: f?.sell ?? 0, fam,
      monthProfit: st.month.profit, monthN: st.month.n, monthExpenses: st.month.expenses,
      daysInStock: arrived ? Math.max(0, Math.floor((now.getTime() - arrived.getTime()) / 864e5)) : null,
    };
  }
  const sold = sheet.rows.filter((r) => r.status.toLowerCase() === "sold" && r.sell && r.cost != null && r.profit != null);
  const since = now.getTime() - 30 * 864e5;
  const recent = sold.filter((r) => (dmy(r.sold)?.getTime() ?? 0) >= since);
  const avg = (a: SheetRow[], f: (r: SheetRow) => number) => (a.length ? a.reduce((t, r) => t + f(r), 0) / a.length : 0);
  const fam = family(row.name);
  const same = sold.filter((r) => family(r.name) === fam);
  const monthKey = (d: Date | null) => d ? `${d.getUTCFullYear()}-${d.getUTCMonth()}` : "";
  const thisMonth = sold.filter((r) => monthKey(dmy(r.sold)) === monthKey(now));
  const tabNames = ["january", "february", "march", "aprel", "may", "june", "july", "august", "september", "october", "november", "december"];
  const exp = (sheet.expenses?.[tabNames[now.getUTCMonth()]] ?? []).reduce((t, e) => t + e.usd, 0);
  const arrived = dmy(row.arrival);
  return {
    recentN: recent.length, recentProfit: avg(recent, (r) => r.profit!), recentMargin: avg(recent, (r) => r.profit! / r.sell!),
    sameN: same.length, sameProfit: avg(same, (r) => r.profit!), sameSell: avg(same, (r) => r.sell!), fam,
    monthProfit: thisMonth.reduce((t, r) => t + r.profit!, 0), monthN: thisMonth.length, monthExpenses: exp,
    daysInStock: arrived ? Math.max(0, Math.floor((now.getTime() - arrived.getTime()) / 864e5)) : null,
  };
}

const MIN_PROFIT = 20; // the owner's own floor for a laptop (Dec 2026: "$20+ profit")

export function report(sheet: Sheet, row: SheetRow, usd: number, p: Product | null, rate: number, now = new Date()): string {
  const c = calc(row, usd), b = benchmarks(sheet, row, now), cost = row.cost ?? 0;
  const parts = [row.buy != null ? `xarid ${money(row.buy)}` : "", row.ship ? `yo'l ${money(row.ship)}` : "", row.extra ? `qo'shimcha ${money(row.extra)}` : ""].filter(Boolean).join(" + ");
  const title = p ? `${esc(p.short_name || p.model)} (${esc(p.sku)})` : esc(row.name);
  const at = (m: number) => Math.ceil(cost / (1 - m));
  // Visible: cost and profit only. Everything else folds into an expandable quote (tap to open), like the
  // accessories block in the channel's pinned table.
  const head = [
    `📈 <b>${title}</b>`,
    `Tannarx: <b>${money(cost)}$</b>`,
    `Foyda: <b>${sign(c.profit)}</b> · ${money(usd)}$ ga sotilsa`,
  ];
  const more = [
    `Sotish: ${money(usd)}$ (≈ ${som(usd * rate)} so'm)`,
    parts ? `Tannarx tarkibi: ${parts}` : "",
    `Marja ${pct(c.margin)} · tannarxga ${pct(c.roi)} · ≈ ${c.profit < 0 ? "−" : ""}${som(Math.abs(c.profit) * rate)} so'm`,
  ].filter(Boolean);
  if (p?.price_usd && Math.abs(p.price_usd - usd) > 0.5) more.push(`Hozirgi narx ${money(p.price_usd)}$ bo'lsa: ${sign(p.price_usd - cost)} · ${pct((p.price_usd - cost) / p.price_usd)}`);
  more.push(`Minimal maqsad ${MIN_PROFIT}$: ${c.profit >= MIN_PROFIT ? `✅ (${sign(c.profit - MIN_PROFIT)} ortiq)` : `⚠️ ${money(MIN_PROFIT - c.profit)}$ kam`}`);
  if (b.recentN) more.push(`Oxirgi 30 kun: o'rtacha ${sign(b.recentProfit)} · ${pct(b.recentMargin)} (${b.recentN} ta sotuv) → bu ${c.profit >= b.recentProfit ? "o'rtachadan " + money(c.profit - b.recentProfit) + "$ yuqori" : "o'rtachadan " + money(b.recentProfit - c.profit) + "$ past"}`);
  if (b.sameN) more.push(`Shu model («${esc(b.fam)}») oldin ${b.sameN} ta sotilgan: o'rtacha ${money(b.sameSell)}$ ga, foyda ${sign(b.sameProfit)}`);
  if (b.daysInStock != null) more.push(`Omborda: ${b.daysInStock} kun (keldi ${esc(row.arrival)})`);
  else if (row.status.toLowerCase() === "delivering") more.push("Holat: hali yo'lda (sheet: delivering)");
  more.push(`Zararsiz narx: ${Math.ceil(cost)}$ · 10%: ${at(0.10)}$ · 20%: ${at(0.20)}$ · 30%: ${at(0.30)}$`);
  if (b.monthN || b.monthExpenses) more.push(`Shu oy: ${b.monthN} ta sotuv, foyda ${sign(b.monthProfit)}${b.monthExpenses ? `, xarajatlar ${money(b.monthExpenses)}$ → sof ${sign(b.monthProfit - b.monthExpenses)}` : ""}`);
  more.push(`<i>noutgo sheet · ${esc(row.tab)}, ${row.row}-qator · yangilangan ${esc(sheet.synced_at)}</i>`);
  const lines = [...head, `<blockquote expandable>📊 <b>Batafsil</b>\n${more.join("\n")}</blockquote>`];
  return lines.join("\n");
}

export const HELP = `📈 <b>Foyda hisoblash</b> (faqat siz ko'rasiz)
Yozing: <code>SKU narx</code> yoki <code>post narx</code>
Masalan: <code>P1972 290</code> · <code>2014 240$</code> · <code>P2002 6,5mln</code> · <code>surface laptop 5 16/512 420</code>
Narxsiz yozsangiz (<code>P1972</code>) hozirgi narx bo'yicha hisoblayman.
Xarajatlar noutgo sheet'dan olinadi.`;

// Used by the sync step: sold rows → Stats.
export function buildStats(rows: SheetRow[], expenses: Sheet["expenses"], now = new Date()): Stats {
  const sheet: Sheet = { synced_at: "", rows, expenses };
  const b = benchmarks({ ...sheet, stats: undefined }, { name: "", tab: "", row: 0, buy: null, ship: null, extra: null, cost: null, sell: null, profit: null, status: "", arrival: "", sold: "" }, now);
  const families: Stats["families"] = {};
  for (const r of rows) {
    if (r.status.toLowerCase() !== "sold" || !r.sell || r.profit == null) continue;
    const k = family(r.name), f = families[k] ?? { n: 0, sell: 0, profit: 0 };
    f.sell = (f.sell * f.n + r.sell) / (f.n + 1); f.profit = (f.profit * f.n + r.profit) / (f.n + 1); f.n++;
    families[k] = f;
  }
  for (const f of Object.values(families)) { f.sell = r2(f.sell); f.profit = r2(f.profit); }
  return { recent: { n: b.recentN, profit: r2(b.recentProfit), margin: Math.round(b.recentMargin * 1000) / 1000 }, month: { n: b.monthN, profit: r2(b.monthProfit), expenses: b.monthExpenses }, families };
}
