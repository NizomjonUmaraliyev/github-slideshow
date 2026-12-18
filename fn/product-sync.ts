// Admin helper: collect photo/video file_ids of channel listings into products.photo_ids (largest size Telegram keeps).
// items: [{sku, anchor}] — anchor = the post that carries the caption; the rest of its album is collected in order.
// Or [{sku, from, to}] for an explicit range.
// A forwarded copy loses media_group_id, so the album is found from channel_posts (saved by noutgo-hub for every
// channel post): the anchor plus the following caption-less photo/video posts sent within 3 seconds of it.
// Each message is read by silently forwarding it to the owner's control group (his chat if none) and deleting the copy.
import { createClient } from "npm:@supabase/supabase-js@2";
const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CHANNEL = -1002274386795, ADMIN = 7420108945;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function tg(m: string, b: unknown) {
  for (let i = 0; i < 5; i++) {
    try { const r = await (await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json(); if (r.error_code !== 429) return r; await sleep(((r.parameters?.retry_after ?? 2) + 1) * 1000); }
    catch (_e) { await sleep(1500); }
  }
  return { ok: false };
}
let READ_CHAT = ADMIN;
const cache = new Map<number, any>();
async function read(id: number) {
  if (cache.has(id)) return cache.get(id);
  const f = await tg("forwardMessage", { chat_id: READ_CHAT, from_chat_id: CHANNEL, message_id: id, disable_notification: true });
  const m = f.ok ? f.result : null;
  if (m) await tg("deleteMessage", { chat_id: READ_CHAT, message_id: m.message_id });
  cache.set(id, m); return m;
}
async function albumFromLog(anchor: number): Promise<number[]> {
  const { data } = await db.from("channel_posts").select("message_id,kind,text,posted_at").gte("message_id", anchor).lte("message_id", anchor + 12).order("message_id");
  const rows = data ?? [];
  if (!rows.length || rows[0].message_id !== anchor) return [anchor];
  const t0 = new Date(rows[0].posted_at).getTime();
  const ids = [anchor];
  for (const r of rows.slice(1)) {
    if (r.message_id !== ids[ids.length - 1] + 1) break;
    if ((r.text ?? "").trim() || !["photo", "video"].includes(r.kind)) break;
    if (Math.abs(new Date(r.posted_at).getTime() - t0) > 3000) break;
    ids.push(r.message_id);
  }
  return ids;
}
Deno.serve(async (req) => {
  const b = await req.json().catch(() => ({}));
  const { data } = await db.from("bot_settings").select("value").eq("key", "selftest_token").maybeSingle();
  if (!b.t || b.t !== data?.value) return new Response("no", { status: 403 });
  const grp = (await db.from("bot_settings").select("value").eq("key", "admin_group").maybeSingle()).data?.value;
  READ_CHAT = grp ? JSON.parse(grp).id : ADMIN;
  const out: Record<string, unknown> = {};
  for (const it of b.items ?? []) {
    let ids: number[] = [];
    if (it.anchor) {
      const a = await read(it.anchor);
      if (!a) { out[it.sku] = { error: "anchor missing" }; continue; }
      if (a.media_group_id) {
        for (let id = it.anchor - 10; id <= it.anchor + 12; id++) { const m = await read(id); if (m?.media_group_id === a.media_group_id) ids.push(id); }
      } else ids = await albumFromLog(it.anchor);
    } else for (let id = it.from; id <= it.to; id++) ids.push(id);
    const photos: string[] = []; const sizes: string[] = []; let video: string | null = null;
    for (const id of ids) {
      const m = await read(id); if (!m) continue;
      if (m.photo) { const big = m.photo[m.photo.length - 1]; photos.push(big.file_id); sizes.push(`${big.width}x${big.height}`); }
      else if (m.video && !video) video = m.video.file_id;
    }
    if (photos.length && !b.dry) await db.from("products").update({ photo_ids: photos, photo_urls: null, photo_thumbs: null, ...(video ? { video_id: video } : {}) }).eq("sku", it.sku);
    out[it.sku] = { ids, photos: photos.length, sizes, video: !!video };
  }
  return Response.json(out);
});
