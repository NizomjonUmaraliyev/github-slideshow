// Marks @noutgo_uz listing posts as sold without showing any price.
// POST {t, ids:[message_id,...], dry?} — for each post: adds the "Продан🔐 | Sotildi🔐" header if missing, turns the
// "💵 Narxi: …" line into "💵 Narxi: sotilgan", removes the "📉 Arzonladi: old → new" line (channel-price) and turns
// the price at the end of the 🇷🇺 line into "продан".
// Formatting (entities) is kept; old and new text go to channel_edit_log. Posts already in that state are skipped.
// Called by the products trigger when a listing becomes sold, and by hand for backfills.
import { createClient } from "npm:@supabase/supabase-js@2";
const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CHANNEL = -1002274386795, ADMIN = 7420108945;
const HEAD = "Продан🔐 | Sotildi🔐\n";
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
function soldVersion(text: string, ents: any[]) {
  let t = text, es = ents;
  // Price-drop line from channel-price: old price must not stay on a sold post.
  const drop = /^📉[^\n]*\n/m.exec(t);
  if (drop) ({ text: t, ents: es } = splice(t, es, drop.index, drop.index + drop[0].length, ""));
  // Uzbek price line: everything after "Narxi:" on that line.
  const m = /(💵\s*Narxi:)([^\n]*)/.exec(t);
  if (m && m[2].trim() !== "sotilgan") ({ text: t, ents: es } = splice(t, es, m.index + m[1].length, m.index + m[0].length, " sotilgan"));
  // Russian line: the trailing "• 390$" / "• 100 000 сум" / "• ---$" / "• ---" part before ". Заказ" or the end of the line.
  const ru = /^🇷🇺[^\n]*$/m.exec(t);
  if (ru) {
    const line = ru[0];
    const p = /•\s*(?:[\d\s.,]+\s*(?:\$|сум)|-+\s*(?:\$|сум)?)[^•\n]*?(?=(\.\s*Заказ|$))/.exec(line);
    if (p) ({ text: t, ents: es } = splice(t, es, ru.index + p.index, ru.index + p.index + p[0].length, "• продан"));
  }
  if (!t.includes("Sotildi")) ({ text: t, ents: es } = splice(t, es, 0, 0, HEAD));
  return { text: t, ents: es };
}
Deno.serve(async (req) => {
  const b = await req.json().catch(() => ({}));
  const { data } = await db.from("bot_settings").select("value").eq("key", "selftest_token").maybeSingle();
  if (!b.t || b.t !== data?.value) return new Response("no", { status: 403 });
  const grp = (await db.from("bot_settings").select("value").eq("key", "admin_group").maybeSingle()).data?.value;
  const READ_CHAT = grp ? JSON.parse(grp).id : ADMIN;
  const out: unknown[] = [];
  for (const id of (b.ids ?? []).map(Number)) {
    // Read the post by forwarding it silently to the owner's control group (or his chat if none) and deleting the copy.
    const f = await tg("forwardMessage", { chat_id: READ_CHAT, from_chat_id: CHANNEL, message_id: id, disable_notification: true });
    if (!f.ok) { out.push({ id, error: "not found" }); continue; }
    await tg("deleteMessage", { chat_id: READ_CHAT, message_id: f.result.message_id });
    const m = f.result, isCap = m.caption !== undefined, text: string = m.text ?? m.caption ?? "";
    const r = soldVersion(text, m.entities ?? m.caption_entities ?? []);
    if (r.text === text) { out.push({ id, skipped: "already sold, no price" }); continue; }
    if (b.dry) { out.push({ id, preview: r.text }); continue; }
    const e = isCap ? await tg("editMessageCaption", { chat_id: CHANNEL, message_id: id, caption: r.text, caption_entities: r.ents, ...(m.reply_markup ? { reply_markup: m.reply_markup } : {}) })
                    : await tg("editMessageText", { chat_id: CHANNEL, message_id: id, text: r.text, entities: r.ents, link_preview_options: { is_disabled: true }, ...(m.reply_markup ? { reply_markup: m.reply_markup } : {}) });
    await db.from("channel_edit_log").insert({ message_id: id, kind: "sold:" + (isCap ? "caption" : "text"), old_text: text, new_text: r.text, ok: !!e.ok, err: e.ok ? null : e.description });
    out.push({ id, ok: !!e.ok, err: e.ok ? undefined : e.description });
    await sleep(400);
  }
  return Response.json(out);
});
