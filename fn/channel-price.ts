// Price drops on @noutgo_uz listing posts.
// POST {t, items:[{id, old, new, sku?, name?, defect?, replace?}], dry?, rate?, reply?}
//   - adds/updates a line above the price: "📉 Arzonladi: <s>old$</s> ❌ → new$ ✅"
//     (kept off the "Narxi" line on purpose: noutgo.uz reads the first $ amount on that line)
//   - "💵 Narxi:" line → "new$ (≈X,X mln so‘m)" at today's CBU rate (or `rate`)
//   - Russian line price → new
//   - defect: appended to the "Kamchiligi" line (or added as a new line after "Holati")
//   - reply: posts a short silent reply under the ad with the new price and an order button
// dry: returns the new caption and its length (captions max 1024) without editing anything.
// channel-sold removes the 📉 line when the item sells, so no old price stays after a sale.
import { createClient } from "npm:@supabase/supabase-js@2";
const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const db = createClient(Deno.env.get("SUPABASE_URL")!, key, { auth: { persistSession: false } });
const CHANNEL = -1002274386795, ADMIN = 7420108945;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function tg(m: string, b: unknown) {
  for (let i = 0; i < 5; i++) {
    try { const r = await (await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json(); if (r.error_code !== 429) return r; await sleep(((r.parameters?.retry_after ?? 2) + 1) * 1000); }
    catch (_e) { await sleep(1500); }
  }
  return { ok: false, description: "gave up" };
}
// Replace [start,end) with `rep`, shifting entity offsets (UTF-16, same unit as JS strings).
function splice(text: string, ents: any[], start: number, end: number, rep: string) {
  const d = rep.length - (end - start);
  const es = ents.map((e) => {
    const s = e.offset, f = e.offset + e.length;
    if (s >= end) return { ...e, offset: s + d };
    if (f <= start) return e;
    if (s <= start && f >= end) return { ...e, length: e.length + d };
    return null;
  }).filter((e) => e && e.length > 0);
  return { text: text.slice(0, start) + rep + text.slice(end), ents: es };
}
const mln = (usd: number, rate: number) => (Math.round(usd * rate / 100000) / 10).toFixed(1).replace(".", ",");

function priceVersion(text: string, ents: any[], it: any, rate: number) {
  let t = text, es = ents;
  // 0) exact wording swaps for this post (it.replace: [[from, to], ...]) — used to keep long captions under 1024
  for (const [from, to] of it.replace ?? []) { const i = t.indexOf(from); if (i >= 0) ({ text: t, ents: es } = splice(t, es, i, i + from.length, to)); }
  // 1) drop an earlier 📉 line (a second price drop replaces it)
  const prev = /^📉[^\n]*\n/m.exec(t);
  if (prev) ({ text: t, ents: es } = splice(t, es, prev.index, prev.index + prev[0].length, ""));
  // 2) price line
  const m = /(💵\s*Narxi:)([^\n]*)/.exec(t);
  if (!m) throw new Error("no Narxi line");
  ({ text: t, ents: es } = splice(t, es, m.index + m[1].length, m.index + m[0].length, ` ${it.new}$ (≈${mln(it.new, rate)} mln so‘m)`));
  // 3) 📉 line just above the price line, old price struck through — only for a real drop (a raise shows just the new price)
  const lineStart = m.index;
  if (it.new < it.old) {
  const pre = "📉 ", old = `${it.old}$`, post = ` ❌ → ${it.new}$ ✅\n`;
  ({ text: t, ents: es } = splice(t, es, lineStart, lineStart, pre + old + post));
  es.push({ type: "strikethrough", offset: lineStart + pre.length, length: old.length });
  es.push({ type: "bold", offset: lineStart + pre.length + old.length + 5, length: `${it.new}$`.length });
  }
  // 4) Russian line: "• 320$" → "• 299$"
  const ru = /^🇷🇺[^\n]*$/m.exec(t);
  if (ru) {
    const p = /•\s*(\d[\d\s]*)\s*\$/.exec(ru[0]);
    if (p) ({ text: t, ents: es } = splice(t, es, ru.index + p.index, ru.index + p.index + p[0].length, `• ${it.new}$`));
  }
  // 5) defect note
  if (it.defect) {
    const k = /(Kamchiligi:)([^\n]*)/.exec(t);
    if (k) {
      const cur = k[2].trim().replace(/[.;]\s*$/, "");
      if (!cur.includes(it.defect)) ({ text: t, ents: es } = splice(t, es, k.index + k[1].length, k.index + k[0].length, ` ${cur}; ${it.defect}`));
    } else {
      const h = /^[^\n]*Holati[^\n]*\n/m.exec(t);
      const at = h ? h.index + h[0].length : 0;
      ({ text: t, ents: es } = splice(t, es, at, at, `⚠️ Kamchiligi: ${it.defect}\n`));
    }
  }
  // 6) captions on photos are limited to 1024: drop lines that repeat what the channel and table already say
  const TRIM = [/^🚚[^\n]*yetkazib berish[^\n]*\n/m, /^\n?📣 @noutgo_uz\s*$/m];
  const trimmed: string[] = [];
  for (const re of TRIM) {
    if (t.length <= 1024) break;
    const x = re.exec(t);
    if (x) { ({ text: t, ents: es } = splice(t, es, x.index, x.index + x[0].length, "")); trimmed.push(x[0].trim()); }
  }
  t = t.replace(/\s+$/, "");
  es = es.filter((e) => e.offset < t.length).map((e) => ({ ...e, length: Math.min(e.length, t.length - e.offset) }));
  es.sort((a, b) => a.offset - b.offset);
  return { text: t, ents: es, trimmed };
}

async function cbuRate() {
  const r = await (await fetch("https://cbu.uz/uz/arkhiv-kursov-valyut/json/USD/")).json();
  return Number(r?.[0]?.Rate);
}

Deno.serve(async (req) => {
  const b = await req.json().catch(() => ({}));
  const { data } = await db.from("bot_settings").select("value").eq("key", "selftest_token").maybeSingle();
  if (!b.t || b.t !== data?.value) return new Response("no", { status: 403 });
  const rate = Number(b.rate) || await cbuRate();
  if (!(rate > 5000)) return Response.json({ error: "no CBU rate" }, { status: 502 });
  const grp = (await db.from("bot_settings").select("value").eq("key", "admin_group").maybeSingle()).data?.value;
  const READ_CHAT = grp ? JSON.parse(grp).id : ADMIN;
  const out: unknown[] = [];
  for (const it of b.items ?? []) {
    const id = Number(it.id);
    if (b.reply) {
      const text = `📉 <b>Narx tushdi!</b>\n${it.name ? `${it.name}\n` : ""}<s>${it.old}$</s> ❌ → <b>${it.new}$</b> ✅  (≈${mln(it.new, rate)} mln so‘m)`;
      const r = await tg("sendMessage", { chat_id: CHANNEL, text, parse_mode: "HTML", disable_notification: true, reply_parameters: { message_id: id, allow_sending_without_reply: false },
        reply_markup: it.sku ? { inline_keyboard: [[{ text: "🛒 Buyurtma berish", url: `https://t.me/noutgo_robot?start=${it.sku}` }]] } : undefined });
      await db.from("channel_edit_log").insert({ message_id: id, kind: "price:reply", old_text: null, new_text: text, ok: !!r.ok, err: r.ok ? null : r.description });
      out.push({ id, reply: r.ok ? r.result.message_id : null, err: r.ok ? undefined : r.description });
      await sleep(1200);
      continue;
    }
    // Read the post by forwarding it silently to the owner's control group (or his chat if none) and deleting the copy.
    const f = await tg("forwardMessage", { chat_id: READ_CHAT, from_chat_id: CHANNEL, message_id: id, disable_notification: true });
    if (!f.ok) { out.push({ id, error: "not found" }); continue; }
    await tg("deleteMessage", { chat_id: READ_CHAT, message_id: f.result.message_id });
    const msg = f.result, isCap = msg.caption !== undefined, text: string = msg.text ?? msg.caption ?? "";
    let r;
    try { r = priceVersion(text, msg.entities ?? msg.caption_entities ?? [], it, rate); }
    catch (e) { out.push({ id, error: String(e) }); continue; }
    const len = r.text.length;
    if (b.dry) { out.push({ id, len, too_long: isCap && len > 1024, trimmed: r.trimmed, preview: r.text }); continue; }
    if (isCap && len > 1024) { out.push({ id, error: `caption ${len} > 1024` }); continue; }
    const e = isCap ? await tg("editMessageCaption", { chat_id: CHANNEL, message_id: id, caption: r.text, caption_entities: r.ents, ...(msg.reply_markup ? { reply_markup: msg.reply_markup } : {}) })
                    : await tg("editMessageText", { chat_id: CHANNEL, message_id: id, text: r.text, entities: r.ents, link_preview_options: { is_disabled: true }, ...(msg.reply_markup ? { reply_markup: msg.reply_markup } : {}) });
    await db.from("channel_edit_log").insert({ message_id: id, kind: "price:" + (isCap ? "caption" : "text"), old_text: text, new_text: r.text, ok: !!e.ok, err: e.ok ? null : e.description });
    out.push({ id, ok: !!e.ok, len, trimmed: r.trimmed, err: e.ok ? undefined : e.description });
    await sleep(500);
  }
  return Response.json({ rate, out });
});
