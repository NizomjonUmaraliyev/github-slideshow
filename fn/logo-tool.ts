// Channel logo day/night switch (cron 07:00 light / 19:00 dark Tashkent) and cleanup of "photo updated" notices.
// Posts are read by forwarding them silently to the owner's control group (his private chat if none) and deleting the copy.
import { createClient } from "npm:@supabase/supabase-js@2";
import { decodeBase64 } from "jsr:@std/encoding@1/base64";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const api = `https://api.telegram.org/bot${BOT}`;
const CH = "@noutgo_uz";
const j = (x: unknown) => new Response(JSON.stringify(x), { headers: { "content-type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tg = async (m: string, b: unknown) => (await fetch(`${api}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
async function asset(name: string) { const { data } = await db.from("branding_assets").select("b64").eq("name", name).maybeSingle(); return data ? decodeBase64(data.b64) : null; }
async function setting(k: string) { const { data } = await db.from("bot_settings").select("value").eq("key", k).maybeSingle(); return data?.value ?? null; }
async function put(k: string, v: string) { await db.from("bot_settings").upsert({ key: k, value: v }); }
async function admin() {
  const g = await setting("admin_group");
  if (g) return JSON.parse(g).id;
  const { data: o } = await db.from("bot_owners").select("owner_chat").limit(1); return o![0].owner_chat;
}

// Service messages can't be forwarded; real posts can (the test copy is deleted at once).
async function kind(id: number, adm: number): Promise<"real" | "notice" | "none"> {
  const f = await tg("forwardMessage", { chat_id: adm, from_chat_id: CH, message_id: id, disable_notification: true });
  if (f.ok) { tg("deleteMessage", { chat_id: adm, message_id: f.result.message_id }); return "real"; }
  return /can't be forwarded/.test(f.description || "") ? "notice" : "none";
}
async function cleanNotices() {
  const adm = await admin();
  let id = Number((await setting("channel_last_id")) || "1774");
  const deleted: number[] = []; let misses = 0; let last = id;
  while (misses < 4 && id < last + 80) {
    id++;
    const k = await kind(id, adm);
    if (k === "real") { last = id; misses = 0; }
    else if (k === "notice") { const d = await tg("deleteMessage", { chat_id: CH, message_id: id }); if (d.ok) deleted.push(id); last = id; misses = 0; }
    else misses++;
  }
  await put("channel_last_id", String(last));
  return { deleted, last };
}

async function switchTo(mode: "light" | "dark", force: boolean) {
  if (!force && (await setting("logo_mode")) === mode) return { skipped: true, mode };
  const adm = await admin();
  const last = Number((await setting("channel_last_id")) || "1774");
  const fd = new FormData();
  fd.append("chat_id", CH);
  fd.append("photo", new Blob([(await asset(mode))!], { type: mode === "light" ? "image/png" : "image/jpeg" }), mode + (mode === "light" ? ".png" : ".jpg"));
  const t0 = Date.now();
  const set = await (await fetch(`${api}/setChatPhoto`, { method: "POST", body: fd })).json();
  if (!set.ok) return { step: "setChatPhoto", set };
  const tSet = Date.now();
  let deletedId = 0, by = "";
  // 1) the hub (webhook) deletes the notice the moment Telegram reports it
  for (let i = 0; i < 10 && !deletedId; i++) {
    await sleep(200);
    const v = await setting("logo_notice_deleted");
    if (v) { const o = JSON.parse(v); if (o.at >= t0) { deletedId = o.id; by = "hub"; } }
  }
  // 2) backup: find it ourselves
  if (!deletedId) {
    for (let i = 0; i < 6 && !deletedId; i++) {
      const k = await kind(last + 1, adm);
      if (k === "notice") { const d = await tg("deleteMessage", { chat_id: CH, message_id: last + 1 }); if (d.ok) { deletedId = last + 1; by = "tool"; } break; }
      if (k === "real") break;
      await sleep(250);
    }
  }
  if (deletedId) await put("channel_last_id", String(Math.max(deletedId, Number((await setting("channel_last_id")) || 0))));
  const slow = deletedId ? null : await cleanNotices();
  await put("logo_mode", mode);
  const res = { mode, setMs: tSet - t0, deletedId, by, slow, at: new Date().toISOString() };
  await put("logo_last", JSON.stringify(res));
  if (!deletedId && !(slow && slow.deleted.length)) await tg("sendMessage", { chat_id: adm, text: "⚠️ Logo almashtirildi, lekin kanaldagi 'rasm yangilandi' xabarini topa olmadim. Iltimos, kanalni tekshiring." });
  return res;
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  if (u.searchParams.get("t") !== (await setting("selftest_token"))) return new Response("no", { status: 403 });
  const a = u.searchParams.get("a");
  if (a === "switch") {
    let mode = u.searchParams.get("mode") as "light" | "dark" | "auto" | null;
    if (!mode || mode === "auto") { const h = (new Date().getUTCHours() + 5) % 24; mode = h >= 7 && h < 19 ? "light" : "dark"; }
    return j(await switchTo(mode, u.searchParams.get("force") === "1"));
  }
  if (a === "clean") return j(await cleanNotices());
  return j({ err: "unknown action" });
});
