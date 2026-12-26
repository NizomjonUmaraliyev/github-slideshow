// Pinned "Hozir sotuvda" table in @noutgo_uz. Calm, website-like style: few emoji, one table, short footer.
// POST {t, mode: "auto"}                    → builds the table from products (status available) and edits the pinned post.
// POST {t, mode: "auto", preview: true}     → returns the HTML only.
// POST {t, html, mode: "edit", message_id?} → rewrites the pinned table (or the given post) in place.
// POST {t, html?, mode: "repost"}           → posts a fresh table (auto HTML when html is empty), pins it, removes the pin
//   notice; the old table is deleted, or (if older than 48h, which bots can't delete) replaced by a link to the new one.
// POST {t, mode: "post", text, reply_to?, dry?}         → one plain HTML post in the channel (no pin), logged to channel_edit_log.
// POST {t, mode: "buttons"}                  → resets the pinned table's buttons to the standard set.
// Called every 5 minutes by cron job catalog-table-refresh when bot_settings.catalog_dirty = '1'.
import { createClient } from "npm:@supabase/supabase-js@2";
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const db = createClient(Deno.env.get("SUPABASE_URL")!, key, { auth: { persistSession: false } });
const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const CH = -1002274386795;
const PHONE = "+998 20 036 20 03";
const SLOGAN = "tekshirilgan b/u noutbuklar — original zaryadlovchisi bilan";
const tg = async (m: string, b: unknown) => (await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
const setting = async (k: string) => (await db.from("bot_settings").select("value").eq("key", k).maybeSingle()).data?.value ?? "";
// Channel posts can't carry web_app buttons, so the button deep-links to /start catalog; the bot answers with the shop app.
async function kb() {
  return { inline_keyboard: [[{ text: "Noutbuklarni ko'rish", url: "https://t.me/noutgo_robot?start=catalog" }], [{ text: "Adminga yozish", url: "https://t.me/noutgo" }, { text: "noutgo.uz", url: "https://noutgo.uz" }]] };
}
const stale = (id: number) => `<p>Bu ro'yxat eskirgan. <b><a href="https://t.me/noutgo_uz/${id}">Hozir sotuvdagi noutbuklar →</a></b></p>`;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const shortName = (p: any) => p.short_name || String(p.model).replace(/\s*\(.*?\)/g, "").split(/\s+—\s+/)[0].replace(/^(Microsoft|Apple)\s+/, "");
const ssdSize = (s: string | null) => (s ?? "").match(/\d+\s*(TB|GB)/i)?.[0].replace(/\s/, "") ?? "";
const priceText = (p: any) => p.category === "laptop" && p.price_usd ? `${p.price_usd}$` : String(p.price ?? "").replace(/\$(\d+)/g, "$1$");

async function autoHtml() {
  const { data } = await db.from("products").select("sku,model,short_name,category,price_usd,price_old_usd,price,ram_gb,ssd,color,channel_msg_id,sort").eq("status", "available").not("sku", "is", null);
  const items = data ?? [];
  const link = (p: any, t: string) => p.channel_msg_id ? `<a href="https://t.me/noutgo_uz/${p.channel_msg_id}">${esc(t)}</a>` : esc(t);
  const laptops = items.filter((p) => p.category === "laptop").sort((a, b) => (a.price_usd ?? 9e9) - (b.price_usd ?? 9e9));
  const acc = items.filter((p) => p.category !== "laptop").sort((a, b) => (a.price_usd ?? 9e9) - (b.price_usd ?? 9e9) || (a.sort ?? 0) - (b.sort ?? 0));
  const rowsL = laptops.map((p) => {
    const mem = [p.ram_gb ? `${p.ram_gb}` : "", ssdSize(p.ssd)].filter(Boolean).join(" / ");
    // Current price only (owner, 24 Dec): the struck-through old price stays in the ad's 📉 line, not in the table.
    return `<tr><td>${link(p, shortName(p))}</td><td>${esc(mem)}</td><td><b>${esc(priceText(p))}</b></td></tr>`;
  }).join("");
  const rowsA = acc.map((p) => `<tr><td>${link(p, shortName(p))}</td><td><b>${esc(priceText(p))}</b></td></tr>`).join("");
  const date = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());
  let h = `<h3>noutgo — hozir sotuvda</h3><p><i>${date} · nomni bossangiz, e’lon ochiladi</i></p>`;
  if (laptops.length) h += `<table bordered striped><tr><th>Noutbuk</th><th>RAM / SSD</th><th>Narx</th></tr>${rowsL}</table>`;
  else h += `<p>Hozir sotuvda noutbuk yo‘q — yangilari tez orada.</p>`;
  // Accessories fold away (Bot API rich messages: <details> = RichBlockDetails, closed by default).
  if (acc.length) h += `<details><summary><b>Aksessuarlar (${acc.length})</b></summary><table bordered striped><tr><th>Mahsulot</th><th>Narx</th></tr>${rowsA}</table></details>`;
  h += `<p>📞 ${PHONE} · <a href="https://t.me/noutgo">@noutgo</a> · <a href="https://noutgo.uz">noutgo.uz</a> · <a href="https://www.instagram.com/noutgo.uz/">Instagram</a><br><a href="https://t.me/noutgo_uz">@noutgo_uz</a> — ${SLOGAN}</p>`;
  return h;
}

Deno.serve(async (req) => {
  const b = await req.json().catch(() => ({}));
  const tok = await setting("selftest_token");
  if (!tok || b.t !== tok) return new Response("forbidden", { status: 403 });
  const cur = Number(await setting("catalog_msg_id")) || 0;
  const markup = await kb();
  // Rich post (tg-slideshow / tg-collage / details…). to:"group" = preview in the owner-only control group (📦 topic),
  // to:"channel" = the real channel post (owner-approved content only). Logged when it goes to the channel.
  if (b.mode === "rich") {
    const html = String(b.html ?? "").trim();
    if (!html) return Response.json({ error: "html" }, { status: 400 });
    let chat: number = CH, thread: number | undefined;
    if (b.to === "group") {
      const { data } = await db.from("bot_settings").select("value").eq("key", "admin_group").maybeSingle();
      const g = data?.value ? JSON.parse(data.value) : null;
      if (!g?.id) return Response.json({ error: "no group" }, { status: 400 });
      chat = g.id; thread = g.topics?.stock;
    } else if (b.to !== "channel") return Response.json({ error: "to" }, { status: 400 });
    const r = await tg("sendRichMessage", { chat_id: chat, ...(thread ? { message_thread_id: thread } : {}), rich_message: { html }, ...(b.reply_markup ? { reply_markup: b.reply_markup } : {}) });
    if (chat === CH) await db.from("channel_edit_log").insert({ message_id: r.ok ? r.result.message_id : 0, kind: "post", old_text: null, new_text: html.slice(0, 4000), ok: !!r.ok, err: r.ok ? null : r.description });
    return Response.json({ ok: !!r.ok, id: r.result?.message_id, err: r.ok ? undefined : r.description });
  }
  // Plain channel post (owner-approved text only), logged; no pin. dry → returns what would be sent.
  if (b.mode === "post") {
    const text = String(b.text ?? "").trim();
    if (!text || text.length > 4096) return Response.json({ error: "text" }, { status: 400 });
    if (b.dry) return Response.json({ text, len: text.length });
    const r = await tg("sendMessage", { chat_id: CH, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(Number(b.reply_to) > 0 ? { reply_parameters: { message_id: Number(b.reply_to), allow_sending_without_reply: false } } : {}) });
    await db.from("channel_edit_log").insert({ message_id: r.ok ? r.result.message_id : 0, kind: "post", old_text: null, new_text: text, ok: !!r.ok, err: r.ok ? null : r.description });
    return Response.json({ ok: !!r.ok, id: r.result?.message_id, err: r.ok ? undefined : r.description });
  }
  if (b.mode === "buttons") return Response.json(await tg("editMessageReplyMarkup", { chat_id: CH, message_id: cur, reply_markup: markup }));
  if (b.mode === "auto") {
    const html = await autoHtml();
    if (b.preview) return Response.json({ html });
    const r = await tg("editMessageText", { chat_id: CH, message_id: cur, rich_message: { html }, reply_markup: markup });
    // "message is not modified" means the table was already current.
    const ok = r.ok || /not modified/i.test(r.description ?? "");
    if (ok) await db.from("bot_settings").upsert({ key: "catalog_dirty", value: "0" });
    return Response.json({ ok, description: r.description });
  }
  if (b.mode === "edit") {
    if (!b.html) return Response.json({ error: "html required" }, { status: 400 });
    const id = Number(b.message_id) || cur;
    return Response.json(await tg("editMessageText", { chat_id: CH, message_id: id, rich_message: { html: b.html }, ...(id === cur ? { reply_markup: markup } : {}) }));
  }
  if (b.mode === "stale") { // point an old table at the current one
    return Response.json(await tg("editMessageText", { chat_id: CH, message_id: Number(b.message_id), rich_message: { html: stale(cur) }, reply_markup: { inline_keyboard: [[{ text: "Yangi ro'yxat", url: `https://t.me/noutgo_uz/${cur}` }]] } }));
  }
  const html = b.html || await autoHtml();
  const sent = await tg("sendRichMessage", { chat_id: CH, rich_message: { html }, reply_markup: markup });
  if (!sent.ok) return Response.json({ step: "send", sent });
  const id = sent.result.message_id;
  await db.from("bot_settings").upsert({ key: "catalog_msg_id", value: String(id) });
  const out: Record<string, unknown> = { id };
  if (cur) out.unpin = (await tg("unpinChatMessage", { chat_id: CH, message_id: cur })).ok;
  out.pin = (await tg("pinChatMessage", { chat_id: CH, message_id: id, disable_notification: true })).ok;
  await new Promise((r) => setTimeout(r, 1500));
  out.notice = (await tg("deleteMessage", { chat_id: CH, message_id: id + 1 })).ok;
  if (cur) {
    out.delete_old = (await tg("deleteMessage", { chat_id: CH, message_id: cur })).ok;
    if (!out.delete_old) out.old_marked = (await tg("editMessageText", { chat_id: CH, message_id: cur, rich_message: { html: stale(id) }, reply_markup: { inline_keyboard: [[{ text: "Yangi ro'yxat", url: `https://t.me/noutgo_uz/${id}` }]] } })).ok;
  }
  await db.from("bot_settings").upsert({ key: "catalog_dirty", value: "0" });
  return Response.json(out);
});
