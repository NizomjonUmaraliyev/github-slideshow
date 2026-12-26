// noutgo-hub v2 — the single Telegram webhook for @noutgo_robot.
//  • Business chats, the discussion group and every non-tester private chat go unchanged to `telegram-bot` (live AI admin).
//  • Testers get the new shop: catalog, photo cards, offers, orders (pickup with 3 payment options, BTS by office),
//    card payment + receipt check, tracking with photo, receipt confirmation + feedback, money-only referrals.
//  • Channel: deletes "photo updated" notices; logs posts / joins / leaves / reactions / comments.
//  While shop_live = 0 every order is a test order: real stock and the channel are never touched.
import { createClient } from "npm:@supabase/supabase-js@2";
import { ctx, route, adminGroup, forget as forgetGroup, TOPICS, ADMIN as OWNER_ID } from "./_admin_route.ts";
import { parseAsk, searchRows, report, HELP as PROFIT_HELP, type Sheet } from "./_profit.ts";
import { latePayable, claimLate, LATE_PAY_HOURS } from "./_late_pay.ts";

const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const GEMINI = Deno.env.get("GEMINI_API_KEY") ?? "";
const SUPA = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const db = createClient(SUPA, KEY, { auth: { persistSession: false } });
const OLD_URL = `${SUPA}/functions/v1/telegram-bot`;
const HUB_URL = `${SUPA}/functions/v1/noutgo-hub`;
const ADMIN = 7420108945;
const CHANNEL = -1002274386795;
const GROUP = -1004390038893;
const PHONE = "+998 20 036 20 03";
const REGIONS = ["Toshkent sh.", "Toshkent vil.", "Samarqand", "Buxoro", "Farg'ona", "Andijon", "Namangan", "Qashqadaryo", "Surxondaryo", "Xorazm", "Navoiy", "Jizzax", "Sirdaryo", "Qoraqalpog'iston"];
const MENU = ["💻 Katalog", "🔎 Byudjet bo'yicha", "📦 Buyurtmalarim", "🎁 Do'stni taklif qilish", "💰 Keshbek", "💬 Admin bilan bog'lanish", "🛠 Admin panel"];
const LEGACY = ["/on", "/off", "/status", "/info", "/address", "/emergency", "/location", "/help"];
const ACTIVE = ["await_pay", "checking", "rejected", "reserved", "paid", "ready", "shipped"];
const INFO_POST = "https://t.me/noutgo_uz/1669";
const PAGES = "https://noutgo.uz/app"; // Mini App + its assets, served through the noutgo.uz website
const INSTAGRAM = "https://www.instagram.com/noutgo.uz/";
const FX = { party: "5046509860389126442", fire: "5104841245755180586", like: "5107584321108051014", heart: "5159385139981059251" };
const ST: Record<string, string> = { await_pay: "⏳ to'lov kutilmoqda", checking: "🔎 chek tekshirilmoqda", reserved: "🔒 band qilingan", paid: "✅ to'landi", ready: "📦 olib ketishga tayyor", shipped: "🚚 yo'lda", delivered: "📬 yetkazildi", received: "🎉 qabul qilindi", cancelled: "❌ bekor qilingan", expired: "⌛ muddati o'tgan", rejected: "⚠️ to'lov topilmadi" };

// ------------------------------------------------------------------ helpers
async function sha(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}
async function tg(method: string, body: Record<string, unknown>) {
  body = await route(method, body, (k) => setting(k));
  const dry = ctx.getStore()?.dry;
  if (dry) { dry.push({ method, body }); return { ok: true, result: { message_id: 900000 + dry.length, message_thread_id: 7, chat: { id: body.chat_id } } }; }
  const r = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.ok) console.error("tg", method, j.description);
  return j;
}
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const som = (n: number) => Math.round(Number(n) || 0).toLocaleString("ru-RU").replace(/[  ,]/g, " ");
async function setting(k: string, d = "") { const { data } = await db.from("bot_settings").select("value").eq("key", k).maybeSingle(); return data?.value ?? d; }
async function setSetting(k: string, v: string) { await db.from("bot_settings").upsert({ key: k, value: v }); }
async function num(k: string, d: number) { return Number(await setting(k, String(d))) || d; }
async function live() { return (await setting("shop_live", "0")) === "1"; }
async function appUrl() { return await setting("miniapp_url", ""); }
async function log(source: string, kind: string, user_id?: number | null, product_id?: number | null, data?: unknown) {
  await db.from("events").insert({ source, kind, user_id: user_id ?? null, product_id: product_id ?? null, data: data ?? null });
}
async function forward(update: unknown) {
  const dry = ctx.getStore()?.dry; if (dry) { dry.push({ method: "forward→old bot", body: {} }); return; }
  const r = await fetch(OLD_URL, { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": await sha("noutgo:" + BOT) }, body: JSON.stringify(update) });
  if (!r.ok) console.error("forward failed", r.status);
}
async function send(chat: number, text: string, extra: Record<string, unknown> = {}) {
  return tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
}
async function rich(chat: number, html: string, fallback: string, markup?: unknown, effect?: string) {
  const fx = effect ? { message_effect_id: effect } : {};
  const r = await tg("sendRichMessage", { chat_id: chat, rich_message: { html }, ...fx, ...(markup ? { reply_markup: markup } : {}) });
  if (r.ok) return r;
  return send(chat, fallback, { ...fx, ...(markup ? { reply_markup: markup } : {}) });
}
// Animated emoji stickers from Telegram's official set, cached in settings.
async function sticker(chat: number, emoji: string) {
  try {
    let map = JSON.parse((await setting("anim_stickers")) || "{}");
    if (!Object.keys(map).length) {
      const s = await tg("getStickerSet", { name: "AnimatedEmojies" });
      for (const x of s.result?.stickers ?? []) if (x.emoji && !map[x.emoji]) map[x.emoji] = x.file_id;
      if (Object.keys(map).length) await setSetting("anim_stickers", JSON.stringify(map));
    }
    const id = map[emoji] ?? map[emoji.replace("\ufe0f", "")] ?? map["🎉"];
    if (id) await tg("sendSticker", { chat_id: chat, sticker: id });
  } catch (e) { console.error("sticker", e); }
}
// Per-key flood guard (Postgres, atomic). Fails open if the DB call errors.
async function allow(key: string, limit: number, windowS = 60) {
  const { data, error } = await db.rpc("rl_hit", { p_key: key, p_limit: limit, p_window_s: windowS });
  return error ? true : data !== false;
}
const react = (chat: number, message_id: number, emoji: string) => tg("setMessageReaction", { chat_id: chat, message_id, reaction: [{ type: "emoji", emoji }] });
const CUSTOMER_CMDS = [
  { command: "start", description: "Bosh menyu" },
  { command: "katalog", description: "Sotuvdagi noutbuklar" },
  { command: "buyurtmalar", description: "Buyurtmalarim" },
  { command: "keshbek", description: "Bonus balansim" },
  { command: "yordam", description: "Yordam va aloqa" },
];
const ADMIN_CMDS = [
  { command: "admin", description: "🛠 Admin panel" }, { command: "orders", description: "🛠 Buyurtmalarni boshqarish" }, { command: "neworder", description: "🛠 Mijozga buyurtma tugmasi" }, { command: "stats", description: "🛠 Statistika" },
  { command: "testers", description: "🛠 Testerlar" }, { command: "card", description: "🛠 To'lov kartasi" }, { command: "status", description: "🛠 AI holati" },
  { command: "on", description: "🛠 AI yoqish" }, { command: "off", description: "🛠 AI o'chirish" },
];
async function syncCommands(chatId: number, role: string) {
  return tg("setMyCommands", { scope: { type: "chat", chat_id: chatId }, commands: role === "admin" ? [...CUSTOMER_CMDS, ...ADMIN_CMDS] : CUSTOMER_CMDS });
}
const due = (o: any) => Math.max(0, Number(o.total_uzs) - Number(o.paid_uzs ?? 0));
const who = (c: any) => `${esc(c?.first_name ?? c?.name ?? "")}${c?.username ? " @" + esc(c.username) : ""}`;
// Owner's buttons under a customer's price offer: accept it, send his own counter price, or decline.
const offerKb = (id: number, v: number) => ({ inline_keyboard: [[{ text: `✅ ${v}$ qabul`, callback_data: `aok:${id}:${v}`, style: "success" }, { text: "↔️ Qarshi taklif", callback_data: `aco:${id}` }], [{ text: "❌ Rad etish", callback_data: `ano:${id}`, style: "danger" }]] });
const midPrice = (v: number, list: number) => Math.min(list, Math.max(v + 5, Math.round((v + list) / 2 / 5) * 5));
// Sends the owner's counter price to the customer; the customer's "roziman" goes through the normal acc: flow.
async function sendCounter(chat: number, offId: number, c: number) {
  const { data: off } = await db.from("offers").select("*,products(sku,model,price_usd,status)").eq("id", offId).maybeSingle();
  if (!off) return send(chat, "Taklif topilmadi.");
  const p = off.products;
  if (p.status !== "available") return send(chat, `⚠️ ${esc(p.model)} endi sotuvda emas — qarshi taklif yuborilmadi.`);
  if (!(c > 0) || c > p.price_usd) return send(chat, `⚠️ Narx 1–${p.price_usd}$ oralig'ida bo'lsin (ro'yxatdagi narx ${p.price_usd}$).`);
  const s = await session(off.user_id); s.counters = s.counters ?? {}; s.counters[p.sku] = c; await setSession(off.user_id, s);
  await db.from("offers").update({ decision: "countered", decided_by: "admin", final_usd: c }).eq("id", off.id);
  const r = await send(off.user_id, `💬 Taklifingiz uchun rahmat! <b>${esc(p.model)}</b> — ${off.amount_usd}$ ga bera olmaymiz, lekin siz uchun <b>${c}$</b> qila olamiz.`, { reply_markup: { inline_keyboard: [[{ text: `✅ ${c}$ ga roziman`, callback_data: `acc:${p.sku}:${c}`, style: "success" }], [{ text: "💬 Boshqa narx", callback_data: `off:${p.sku}` }]] } });
  return send(chat, r?.ok === false ? `⚠️ Mijozga yuborilmadi: ${esc(r.description ?? "")}` : `↔️ Qarshi taklif yuborildi: ${esc(p.model)} — <b>${c}$</b> (mijoz taklifi ${off.amount_usd}$). Javobini shu yerda ko'rasiz.`);
}

// ------------------------------------------------------------------ testers & customers
type Tester = { user_id: number; role: "admin" | "tester" | "customer" };
// ilike pattern that matches the username exactly (case-insensitive): "_" and "%" are literal, not wildcards.
const likeExact = (u: string) => String(u).replace(/[\\%_]/g, (c) => "\\" + c);
async function tester(from: any): Promise<Tester | null> {
  if (!from) return null;
  let { data } = await db.from("bot_testers").select("user_id,username,role").eq("user_id", from.id).maybeSingle();
  if (!data && from.username) {
    // Username only claims an invite that has no Telegram ID yet — a re-registered username can't take over an existing tester.
    const r = await db.from("bot_testers").select("id,user_id,username,role").ilike("username", likeExact(from.username)).is("user_id", null).maybeSingle();
    if (r.data) { await db.from("bot_testers").update({ user_id: from.id }).eq("id", (r.data as any).id).is("user_id", null); data = { ...r.data, user_id: from.id } as any; }
  }
  // Once the shop is live (shop_live = 1) everyone is a customer; before that only listed testers get the shop.
  if (!data) return (await live()) ? { user_id: from.id, role: "customer" } : null;
  // Admin rights are bound to the owner's fixed Telegram ID, never to a table row alone.
  const role = (data as any).role === "admin" && from.id !== ADMIN ? "tester" : (data as any).role;
  return { user_id: from.id, role };
}
// ------------------------------------------------------------------ cashback (admin side + links)
// Balances change only inside the cb_* SQL functions (row-locked, idempotent). Spend codes and gift codes are
// random; only SHA-256 hashes are stored. Spend codes can be applied only by an admin, once, within 10 minutes.
const usd = (c: number) => (Math.round(Number(c) || 0) / 100).toFixed(2).replace(/\.00$/, "");
async function sha256hex(x: string) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x)))].map((b) => b.toString(16).padStart(2, "0")).join(""); }
const CB_ERR: Record<string, string> = {
  no_code: "Kod topilmadi.", code_used: "Bu kod allaqachon ishlatilgan.", code_expired: "Kod muddati tugagan (10 daqiqa). Mijoz yangi QR ochsin.",
  bad_amount: "Summa noto'g'ri.", bad_order: "Buyurtma to'lanmagan holatda emas yoki boshqa mijozniki.", order_has_cashback: "Bu buyurtmaga keshbek allaqachon qo'llangan.",
  nothing_to_use: "Ishlatiladigan balans yo'q (bonus faqat noutbukka va tasdiqlangan raqam bilan).", already_decided: "Bu so'rov allaqachon ko'rib chiqilgan.",
  bad_price: "Narx 20–5000$ oralig'ida bo'lishi kerak.", no_gift: "Sovg'a topilmadi.", gift_used: "Bu sovg'a allaqachon olingan.", gift_expired: "Sovg'a muddati tugagan.",
  own_gift: "O'zingizning sovg'angizni ola olmaysiz — uni do'stingizga yuboring.",
};
const cbMsg = (e: any) => { const k = Object.keys(CB_ERR).find((x) => String(e?.message ?? "").includes(x)); return k ? CB_ERR[k] : "Xatolik yuz berdi."; };
// Admin opened a customer's spend QR (t.me/noutgo_robot?start=cb_<token>).
async function cbScan(chat: number, adminId: number, token: string) {
  const th = await sha256hex(token);
  const { data: r } = await db.from("cb_redeems").select("id,user_id,status,expires_at").eq("token_hash", th).maybeSingle();
  if (!r || r.status !== "issued" || new Date(r.expires_at) < new Date()) return send(chat, "⚠️ " + (!r ? CB_ERR.no_code : r.status !== "issued" ? CB_ERR.code_used : CB_ERR.code_expired));
  const [{ data: b }, { data: ok }, { data: cu }, { data: os }] = await Promise.all([
    db.rpc("cb_balance", { uid: r.user_id }).single(), db.rpc("cb_welcome_ok", { uid: r.user_id }),
    db.from("customers").select("first_name,username,phone,phone_verified").eq("user_id", r.user_id).maybeSingle(),
    db.from("orders").select("id,number,price_usd,total_uzs,state,cashback_c,products(model,category)").eq("user_id", r.user_id).in("state", ["await_pay", "reserved"]).eq("cashback_c", 0).order("id", { ascending: false }).limit(3),
  ]);
  const s = await session(adminId); s.step = { t: "cb", th, uid: r.user_id }; await setSession(adminId, s);
  const bb: any = b ?? { main_c: 0, welcome_c: 0 };
  const cap = await num("cb_cap_pct", 10);
  const usable = (price: number, laptop: boolean) => Math.min(bb.main_c + (laptop && ok ? bb.welcome_c : 0), Math.floor(price * cap));
  const rows: any[] = (os ?? []).map((o: any) => { const u = usable(Number(o.price_usd), o.products?.category === "laptop"); return u > 0 ? [{ text: `✅ #${o.number} ga ${usd(u)}$ ishlatish`, callback_data: `cbr:o:${o.id}`, style: "success" }] : null; }).filter(Boolean);
  rows.push([{ text: "💻 Boshqa noutbuk xaridi", callback_data: "cbr:x:l" }, { text: "🎧 Aksessuar xaridi", callback_data: "cbr:x:a" }]);
  rows.push([{ text: "❌ Bekor", callback_data: "cbr:cancel" }]);
  return send(chat, `💰 <b>Keshbek kodi</b> (10 daqiqa amal qiladi)\n👤 ${esc(cu?.first_name ?? "")}${cu?.username ? " @" + esc(cu.username) : ""} · ID ${r.user_id}\n📞 ${cu?.phone ? esc(cu.phone) + (cu.phone_verified ? " ✅" : " (tasdiqlanmagan)") : "—"}\n\nKeshbek: <b>${usd(bb.main_c)}$</b>\n🎁 Bonus: <b>${usd(bb.welcome_c)}$</b>${bb.welcome_c ? (ok ? " (faqat noutbukka)" : " — ishlatib bo'lmaydi: raqam tasdiqlanmagan yoki shu raqamga bonus berilgan") : ""}\n\nXaridning ${cap}% igacha ishlatiladi. Qayerga qo'llaymiz?`, { reply_markup: { inline_keyboard: rows } });
}
async function cbApply(chat: number, adminId: number, purchase: number, laptop: boolean, orderId: number | null) {
  const s = await session(adminId); const st = s.step;
  if (st?.t !== "cb" && st?.t !== "cb_amt") return send(chat, "Avval mijozning QR kodini oching.");
  const r = await db.rpc("cb_redeem_apply", { thash: st.th, admin: adminId, purchase, laptop, oid: orderId }).single();
  s.step = null; await setSession(adminId, s);
  if (r.error) return send(chat, "⚠️ " + cbMsg(r.error));
  const x: any = r.data;
  const { data: b } = await db.rpc("cb_balance", { uid: x.user_id }).single();
  const left = (b as any)?.main_c ?? 0;
  await send(x.user_id, `✅ <b>${usd(x.total_c)}$ keshbek</b> xaridingizga ishlatildi${x.used_welcome ? ` (shundan ${usd(x.used_welcome)}$ — bonus)` : ""}.\nQolgan keshbek: <b>${usd(left)}$</b>. Rahmat!`);
  return send(chat, `✅ Ishlatildi: <b>${usd(x.total_c)}$</b>${x.used_welcome ? ` (bonus ${usd(x.used_welcome)}$ + keshbek ${usd(x.used_main)}$)` : ""}\n${orderId ? "Buyurtma summasi kamaytirildi." : `Mijozdan <b>${(purchase - x.total_c / 100).toFixed(2).replace(/\.00$/, "")}$</b> oling (${purchase}$ − ${usd(x.total_c)}$).`}`);
}

// ------------------------------------------------------------------ control group (owner's forum supergroup)
const GROUP_HELP = `<b>noutgo boshqaruv guruhi</b>
Xabarlar mavzularga tushadi: ${TOPICS.map(([, n]) => n).join(" · ")}.

/sync — kanal jadvali va sotilgan e'lonlarni yangilash
/neworder SKU — mijozga yuboriladigan buyurtma tugmasi
/stock — sotuvdagi mahsulotlar
/sold SKU — sotildi deb belgilash (kanal o'zi yangilanadi)
/cb — keshbek holati
/foyda SKU narx — foyda va taqqoslash (📈 Foyda mavzusida shunchaki <code>P1972 290</code>)
/stats · /orders · /admin — avvalgidek
/help — shu ro'yxat`;
async function fnCall(name: string, body: Record<string, unknown>) {
  const dry = ctx.getStore()?.dry; if (dry) { dry.push({ method: "fn:" + name, body }); return { ok: true }; }
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: await setting("selftest_token"), ...body }) });
  return r.json().catch(() => ({ ok: r.ok }));
}
async function bindGroup(m: any) {
  const chat = m.chat.id;
  if (!m.chat.is_forum) return send(chat, "Avval guruh sozlamalarida <b>Topics (Mavzular)</b> ni yoqing, keyin /bind ni qayta yuboring.");
  const old = await adminGroup((k) => setting(k));
  const topics: Record<string, number> = old?.id === chat ? { ...old.topics } : {};
  for (const [key, name, color] of TOPICS) {
    if (topics[key]) continue;
    const r = await tg("createForumTopic", { chat_id: chat, name, icon_color: color });
    if (!r.ok) return send(chat, `⚠️ Mavzu yaratib bo'lmadi: ${esc(r.description)}\nBotni guruhda <b>admin</b> qiling va «Mavzularni boshqarish» huquqini bering.`);
    topics[key] = r.result.message_thread_id;
  }
  await setSetting("admin_group", JSON.stringify({ id: chat, topics }));
  forgetGroup();
  await send(chat, `✅ Guruh ulandi. Bundan buyon barcha bildirishnomalar shu yerga keladi.\n\n${GROUP_HELP}`);
  for (const [key, name] of TOPICS) await tg("sendMessage", { chat_id: chat, message_thread_id: topics[key], text: `${name} — shu mavzu.` });
}
async function groupCommand(m: any, t: Tester) {
  const chat = m.chat.id, text: string = m.text ?? "";
  const [cmd0] = text.split(/\s+/); const cmd = cmd0.split("@")[0]; const arg = text.slice(cmd0.length).trim();
  if (cmd === "/bind") return bindGroup(m);
  if (cmd === "/help" || cmd === "/start") return send(chat, GROUP_HELP);
  if (cmd === "/sync") {
    const { data: sold } = await db.from("products").select("channel_msg_id").eq("status", "sold").not("channel_msg_id", "is", null).order("id", { ascending: false }).limit(30);
    const s = await fnCall("channel-sold", { ids: (sold ?? []).map((x: any) => x.channel_msg_id) });
    const c = await fnCall("channel-catalog", { mode: "auto" });
    const fixed = Array.isArray(s) ? s.filter((x: any) => x.ok).length : 0;
    return send(chat, `🔄 Sinxron: kanal jadvali ${c.ok ? "yangilandi ✅" : "⚠️ " + esc(c.description ?? "xato")}, sotilgan e'lonlar: ${fixed} ta tuzatildi.`);
  }
  if (cmd === "/stock") {
    const items = await products();
    return send(chat, items.length ? `📦 <b>Sotuvda: ${items.length}</b>\n` + items.map((p) => `<code>${esc(p.sku)}</code> ${esc(short(p))} — ${priceTxt(p)}`).join("\n") : "📦 Sotuvda hech narsa yo'q.");
  }
  if (cmd === "/sold") {
    const p = arg ? await bySku(arg.toUpperCase()) : null;
    if (!p) return send(chat, "Foydalanish: <code>/sold SKU</code> (/stock dan oling)");
    if (p.status === "sold") return send(chat, `${esc(short(p))} allaqachon sotilgan.`);
    await db.from("products").update({ status: "sold" }).eq("id", p.id);
    const s = p.channel_msg_id ? await fnCall("channel-sold", { ids: [p.channel_msg_id] }) : null;
    await db.from("bot_settings").upsert({ key: "catalog_dirty", value: "1" });
    const c = await fnCall("channel-catalog", { mode: "auto" });
    return send(chat, `✅ ${esc(short(p))} — sotildi. Kanal e'loni: ${s ? (s[0]?.ok || s[0]?.skipped ? "yangilandi" : "⚠️ " + esc(s[0]?.err ?? s[0]?.error ?? "?")) : "bog'lanmagan"}, jadval: ${c.ok ? "yangilandi" : "⚠️"}.`);
  }
  if (cmd === "/cb") {
    const [{ data: w }, { count: pend }, { data: l }] = await Promise.all([
      db.from("cb_ledger").select("bucket,amount_c"),
      db.from("cb_claims").select("*", { count: "exact", head: true }).eq("status", "pending"),
      db.from("cb_ledger").select("kind,amount_c").gte("created_at", new Date(Date.now() - 7 * 864e5).toISOString()),
    ]);
    const sum = (a: any[] | null, f: (x: any) => boolean) => (a ?? []).filter(f).reduce((t, x) => t + x.amount_c, 0);
    return send(chat, `💰 <b>Keshbek</b>\nMijozlardagi balans: ${usd(sum(w, (x) => x.bucket === "main"))}$ + bonus ${usd(sum(w, (x) => x.bucket === "welcome"))}$\nKutilayotgan so'rovlar: ${pend ?? 0}\n7 kunda berildi: ${usd(sum(l, (x) => x.amount_c > 0))}$ · ishlatildi: ${usd(-sum(l, (x) => x.kind === "redeem"))}$`);
  }
  // 📈 Foyda topic (owner only): "SKU price" → profit and benchmarks from the noutgo sheet costs.
  const grp = await adminGroup((k) => setting(k));
  if (cmd === "/foyda" || (grp?.topics.profit && m.message_thread_id === grp.topics.profit && text && !text.startsWith("/"))) return profitAsk(m);
  // Everything else an admin types here works like in the private chat: admin commands, replies to customers, amounts.
  const s = await session(m.from.id);
  if (text.startsWith("/") || s.step || m.photo || m.document) return onTesterMessage(m, t);
}

// What each topic holds — posted once in a topic when it is created or renamed by ensureTopics.
const TOPIC_NOTE: Record<string, string> = {
  orders: "yangi buyurtmalar, to'lov cheklari, bekor qilish, muddati o'tganlar, trek, qabul qilindi",
  offers: "mijozlarning narx takliflari: ✅ qabul · ↔️ qarshi taklif · ❌ rad",
  chat: "mijoz savollari, AI yordamchi sizni chaqirganda, fikr va baholar",
  bonus: "keshbek, do'st taklifi, mukofotlar, sovg'alar",
  stock: "sotildi, narx o'zgarishi, kanal jadvali va sinxron",
  reports: "kunlik hisobot",
  errors: "tizim xatolari va xavfsizlik ogohlantirishlari",
};
// Renames existing topics to the current TOPICS names, creates missing ones and explains each changed topic.
async function ensureTopics() {
  const g = await adminGroup((k) => setting(k));
  if (!g) return { ok: false, error: "no group" };
  const topics = { ...g.topics }, done: Record<string, string> = {};
  for (const [key, name, color] of TOPICS) {
    if (topics[key]) {
      const r = await tg("editForumTopic", { chat_id: g.id, message_thread_id: topics[key], name });
      done[key] = r.ok ? "renamed" : /TOPIC_NOT_MODIFIED/.test(r.description ?? "") ? "same" : (r.description ?? "?");
      if (!r.ok) continue; // unchanged name or error: no note
    } else {
      const r = await tg("createForumTopic", { chat_id: g.id, name, icon_color: color });
      if (!r.ok) { done[key] = r.description ?? "?"; continue; }
      topics[key] = r.result.message_thread_id; done[key] = "created";
    }
    await tg("sendMessage", { chat_id: g.id, message_thread_id: topics[key], text: `${name} — ${TOPIC_NOTE[key] ?? ""}` });
  }
  await setSetting("admin_group", JSON.stringify({ id: g.id, topics }));
  forgetGroup();
  return { ok: true, done, topics };
}

// ------------------------------------------------------------------ owner-only profit check
async function ensureProfitTopic(): Promise<number | null> {
  const g = await adminGroup((k) => setting(k));
  if (!g) return null;
  if (g.topics.profit) return g.topics.profit;
  const r = await tg("createForumTopic", { chat_id: g.id, name: "📈 Foyda (faqat siz)", icon_color: 0x6FB9F0 });
  if (!r.ok) return null;
  const topics = { ...g.topics, profit: r.result.message_thread_id };
  await setSetting("admin_group", JSON.stringify({ id: g.id, topics }));
  forgetGroup();
  await tg("sendMessage", { chat_id: g.id, message_thread_id: topics.profit, parse_mode: "HTML", text: PROFIT_HELP });
  return topics.profit;
}
async function profitAsk(m: any) {
  const chat = m.chat.id, thread = m.message_thread_id;
  const say = (text: string) => tg("sendMessage", { chat_id: chat, ...(thread ? { message_thread_id: thread } : {}), parse_mode: "HTML", text, link_preview_options: { is_disabled: true } });
  if (m.from?.id !== OWNER_ID) return; // costs and profit are for the owner only
  const raw = await setting("profit_sheet");
  if (!raw) return say("Sheet ma'lumoti hali yuklanmagan. Claude chatida «sync sheet» deb yozing.");
  const sheet: Sheet = JSON.parse(raw);
  const rate = await num("usd_rate", 12000);
  const ask = parseAsk(m.text ?? "", rate);
  if (!ask || !ask.query) return say(PROFIT_HELP);
  const q = ask.query.toUpperCase().replace(/\s+/g, "");
  let p: any = null;
  if (/^P?\d{3,5}$/.test(q)) {
    const n = Number(q.replace("P", ""));
    p = (await db.from("products").select("*").eq("sku", "P" + n).maybeSingle()).data ?? (await db.from("products").select("*").eq("channel_msg_id", n).order("id", { ascending: false }).limit(1).maybeSingle()).data;
  } else if (/^[A-Z0-9-]{3,16}$/.test(q)) p = (await db.from("products").select("*").eq("sku", q).maybeSingle()).data;
  let rows = p ? sheet.rows.filter((r) => r.sku === p.sku) : [];
  if (p && !rows.length) return say(`${esc(p.short_name || p.model)} (${esc(p.sku)}) — noutgo sheet'da tannarxi topilmadi${p.category !== "laptop" ? " (aksessuarlar sheet'da yo'q)" : ""}. Sheet'dagi nomini yozing, masalan: <code>surface book 3 290</code>`);
  if (!p) {
    const open = sheet.rows.filter((r) => r.status.toLowerCase() !== "sold");
    rows = searchRows(open, ask.query);
    if (!rows.length) rows = searchRows(sheet.rows, ask.query).slice(0, 3);
    if (!rows.length) return say(`«${esc(ask.query)}» sheet'da topilmadi.\n\n${PROFIT_HELP}`);
    if (rows[0].sku) p = (await db.from("products").select("*").eq("sku", rows[0].sku).maybeSingle()).data;
  }
  const usd = ask.usd ?? (p?.price_usd ? Number(p.price_usd) : rows[0].sell ?? null);
  if (!usd) return say("Narxni ham yozing, masalan: <code>" + esc(ask.query) + " 300</code>");
  let text = report(sheet, rows[0], usd, p, rate);
  if (rows.length > 1) text += "\n\nYana mos qatorlar: " + rows.slice(1, 4).map((r) => `${esc(r.name)} (${esc(r.tab)} ${r.row}) — tannarx ${r.cost}$ → ${usd - (r.cost ?? 0) >= 0 ? "+" : ""}${Math.round((usd - (r.cost ?? 0)) * 100) / 100}$`).join("; ");
  return say(text);
}

async function customer(from: any): Promise<{ row: any; isNew: boolean }> {
  const { data } = await db.from("customers").select("*").eq("user_id", from.id).maybeSingle();
  if (data) { await db.from("customers").update({ last_seen: new Date().toISOString(), first_name: from.first_name, username: from.username ?? null }).eq("user_id", from.id); return { row: data, isNew: false }; }
  const row = { user_id: from.id, first_name: from.first_name, username: from.username ?? null, lang: from.language_code ?? null };
  const ins = await db.from("customers").insert(row);
  if (!ins.error) await db.rpc("cb_grant_welcome", { uid: from.id }); // $7 welcome bonus, once per account
  return { row: { ...row, session: null, ref_code: null }, isNew: true };
}
async function session(uid: number) { const { data } = await db.from("customers").select("session").eq("user_id", uid).maybeSingle(); return (data?.session ?? {}) as any; }
async function setSession(uid: number, s: unknown) { await db.from("customers").update({ session: s }).eq("user_id", uid); }

// ------------------------------------------------------------------ referrals (money only)
async function refCode(from: any) {
  const { data } = await db.from("customers").select("ref_code").eq("user_id", from.id).maybeSingle();
  if (data?.ref_code) return data.ref_code;
  const code = (String(from.first_name || "NG").replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 6) || "NG") + (100 + Math.floor(Math.random() * 899));
  await db.from("customers").update({ ref_code: code }).eq("user_id", from.id);
  return code;
}
async function applyReferral(from: any, code: string, isNew: boolean) {
  const { data: ref } = await db.from("customers").select("user_id,first_name,username").eq("ref_code", code).maybeSingle();
  if (!ref || ref.user_id === from.id) return;
  if (!isNew) { await send(from.id, "ℹ️ Taklif havolasi faqat botga birinchi marta kirayotgan yangi mijozlar uchun amal qiladi."); return; }
  const ins = await db.from("referrals").insert({ code, referrer_id: ref.user_id, friend_id: from.id, state: "joined", notified: true });
  if (ins.error) return;
  await db.from("customers").update({ referred_by: ref.user_id, source: "ref_" + code }).eq("user_id", from.id);
  const bonus = await num("ref_friend_uzs", 100000), reward = await num("ref_reward_uzs", 150000);
  await log("bot", "referral", from.id, null, { referrer: ref.user_id, code });
  await sticker(from.id, "🎁");
  await send(from.id, `🎁 Sizni <b>${who(ref)}</b> taklif qildi!\nBirinchi noutbukingizga <b>${som(bonus)} so'm</b> chegirma beriladi — u buyurtmada avtomatik hisoblanadi.`);
  await send(ref.user_id, `🎉 Do'stingiz <b>${who(from)}</b> sizning havolangiz orqali botga qo'shildi!\nU noutbuk sotib olib, 14 kun ichida qaytarmasa, sizga <b>${som(reward)} so'm</b> beriladi.`, { message_effect_id: FX.party });
  await send(ADMIN, `👥 <b>Yangi taklif</b>\n${who(from)} (ID ${from.id})\n← taklif qilgan: ${who(ref)} (ID ${ref.user_id}, kod ${esc(code)})`);
}
async function friendDiscount(uid: number) {
  const { data: r } = await db.from("referrals").select("id").eq("friend_id", uid).eq("state", "joined").maybeSingle();
  if (!r) return 0;
  const { count } = await db.from("orders").select("*", { count: "exact", head: true }).eq("user_id", uid).in("state", ["paid", "ready", "shipped", "delivered", "received", "reserved"]);
  return (count ?? 0) ? 0 : await num("ref_friend_uzs", 100000);
}

// ------------------------------------------------------------------ catalog
type P = any;
async function products(category?: string): Promise<P[]> {
  let q = db.from("products").select("*").eq("status", "available").not("sku", "is", null).order("sort");
  if (category) q = q.eq("category", category);
  return (await q).data ?? [];
}
// Sold or reserved items: say so, never show their old price.
const gone = (p: any) => ["sold", "reserved"].includes(p?.status);
async function soldNote(chat: number, p: any) {
  return send(chat, `${p.status === "sold" ? "✅ Bu mahsulot sotilgan." : "🔒 Bu mahsulot hozir band qilingan."}\nSotuvdagi boshqa noutbuklarni ko'ring 👇`, { reply_markup: { inline_keyboard: await appRow() } });
}
async function bySku(sku: string): Promise<P | null> { return (await db.from("products").select("*").eq("sku", sku).maybeSingle()).data; }
// Owner (16 Dec): no colour marks in lists or buttons.
const dot = (_p: P) => "";
const short = (p: P) => (p as any).short_name || String(p.model).replace(/\s*\|.*$/, "").replace("Microsoft ", "").replace("Surface ", "").replace(/\s*\(.*?\)/g, "").replace(/ \d+GB\/\d+\w+/, "");
// Accessories may be priced in so'm (price_uzs, fixed). somOnly = priced in so'm, not USD.
const somOnly = (p: any) => !(Number(p?.price_usd) > 0) && Number(p?.price_uzs) > 0;
const usdOf = (p: any, rate: number) => Number(p?.price_usd) > 0 ? Number(p.price_usd) : somOnly(p) ? Math.round(Number(p.price_uzs) / rate * 100) / 100 : 0;
// Stock items (chargers, cables, feet — SKUs not tied to one channel unit) stay on sale after an order; one-off units
// (every laptop, and accessories with a P<post> SKU) are marked sold/reserved as before.
async function markSold(productId: number, status: "sold" | "reserved") {
  const { data: p } = await db.from("products").select("sku,category").eq("id", productId).maybeSingle();
  if (p && p.category !== "laptop" && !/^P\d/.test(String(p.sku ?? ""))) return;
  await db.from("products").update({ status }).eq("id", productId);
}
const priceTxt = (p: P) => (p.price_usd ? `${p.price_usd}$` : somOnly(p) ? `${som(Number((p as any).price_uzs))} so'm` : esc(p.price));
async function activeOrder(productId: number) {
  return (await db.from("orders").select("id,user_id").eq("product_id", productId).in("state", ACTIVE).maybeSingle()).data;
}
function mainKb(isAdmin: boolean) {
  const rows: any[] = [[{ text: "💻 Katalog" }, { text: "📦 Buyurtmalarim" }], [{ text: "💰 Keshbek" }, { text: "💬 Admin bilan bog'lanish" }]];
  if (isAdmin) rows.push([{ text: "🛠 Admin panel" }]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}
// Mini App buttons must be inline (keyboard-button launches get no login data).
async function appRow(label = "💻 Katalogni ochish (ilova)", hash = "") { const app = await appUrl(); return app ? [[{ text: label, web_app: { url: app + hash }, style: "primary" }]] : []; }

async function showCatalog(chat: number, list?: P[], title = "💻 Hozir sotuvda") {
  if (!list) {
    const app = await appUrl(), all = await products();
    if (app) {
      const n = all.filter((p) => p.category === "laptop").length;
      return send(chat, n ? `Hozir sotuvda <b>${n} ta noutbuk</b>. Rasmlar, narxlar va buyurtma — ilovada 👇` : "Hozir sotuvda noutbuk yo'q — yangilari tez orada. Ilovada kuzatib boring 👇", { reply_markup: { inline_keyboard: [[{ text: "💻 Noutbuklarni ko'rish", web_app: { url: app }, style: "primary" }], [{ text: "💬 Adminga yozish", url: "https://t.me/noutgo" }]] } });
    }
  }
  const items = list ?? await products();
  const laptops = items.filter((p) => p.category === "laptop"), acc = items.filter((p) => p.category !== "laptop");
  if (!items.length) return send(chat, "Bu oraliqda hozir noutbuk yo'q. Yangi kelganda xabar beraylikmi?", { reply_markup: { inline_keyboard: [[{ text: "🔔 Ha, xabar bering", callback_data: "notify" }], [{ text: "💻 Butun katalog", callback_data: "cat" }]] } });
  const rows = (arr: P[]) => arr.map((p) => `<tr><td>${esc(short(p))}</td><td>${p.ram_gb ? p.ram_gb + "GB / " + esc(p.ssd ?? "") : esc(p.screen ?? "")}</td><td><b>${priceTxt(p)}</b> ${dot(p)}</td></tr>`).join("");
  const html = `<h3>${esc(title)}</h3>${laptops.length ? `<table bordered striped><tr><th>Model</th><th>RAM / SSD</th><th>Narx</th></tr>${rows(laptops)}</table>` : ""}${acc.length ? `<h4>🛠 Aksessuarlar</h4><table bordered striped><tr><th>Mahsulot</th><th>Tafsilot</th><th>Narx</th></tr>${rows(acc)}</table>` : ""}<p><i>Batafsil ko'rish uchun tanlang.</i></p>`;
  const fb = `<b>${esc(title)}</b>\n\n` + items.map((p) => `${dot(p)} ${esc(short(p))} — <b>${priceTxt(p)}</b>`).join("\n");
  const kb: any[] = [];
  for (let i = 0; i < items.length; i += 2) kb.push(items.slice(i, i + 2).map((p) => ({ text: `${dot(p)} ${short(p)}`.trim(), callback_data: `card:${p.sku}:0` })));
  kb.push([{ text: "🔎 Byudjet bo'yicha", callback_data: "budget" }, { text: "⚖️ Solishtirish", callback_data: "cmp:" }]);
  kb.push(...(await appRow()));
  return rich(chat, html, fb, { inline_keyboard: kb });
}
async function cardCaption(p: P, uid: number, note = "") {
  const r = await num("usd_rate", 12000), s = await session(uid), deal = s.deals?.[p.sku];
  const lines = [
    `<b>${esc(p.model)}</b>`, "",
    p.cpu ? `⚙️ ${esc(p.cpu)}` : null,
    p.ram_gb ? `🧠 ${p.ram_gb}GB RAM · 🗃 ${esc(p.ssd)}` : null,
    p.screen ? `🖥 ${esc(p.screen)}` : null,
    p.gpu ? `🎮 ${esc(p.gpu)}` : null,
    p.color ? `🎨 ${esc(p.color)}` : null,
    p.battery_pct ? `🔋 Batareya: ${p.battery_pct}%${p.battery_hours ? " · " + esc(p.battery_hours) : ""}` : null,
    p.cond_score ? `✨ Holati: ${esc(p.cond_score)}` : null,
    p.defects ? `⚠️ ${esc(p.defects)}` : null,
    p.category === "laptop" ? "🔌 Original zaryadka · 🛡 2 hafta kafolat" : null,
    "",
    p.price_usd ? `💰 <b>${p.price_usd}$</b> ≈ ${som(p.price_usd * r)} so'm${deal ? `\n🤝 Siz uchun: <b>${deal}$</b>` : ""}` : somOnly(p) ? `💰 <b>${som(Number((p as any).price_uzs))} so'm</b>` : `💰 <b>${esc(p.price)}</b>`,
  ].filter((x) => x !== null);
  return note ? lines.join("\n").slice(0, 1000 - note.length - 2) + "\n\n" + note : lines.join("\n").slice(0, 1000);
}
// A laptop whose order waits for payment / a receipt check stays "available" but can't be ordered: the card says
// "Band" (the same tag as noutgo.uz and the Mini App) and the holder gets a link to their orders instead.
const heldNote = (mine: boolean) => mine ? "🔒 <b>Siz uchun band</b> — buyurtmangiz to'lov yoki chek tekshiruvini kutmoqda." : "🔒 <b>Hozir band</b>: boshqa mijoz buyurtma bergan, to'lovi kutilmoqda. To'lov bo'lmasa, yana sotuvga chiqadi.";
async function cardKb(p: P, i: number, held?: { mine: boolean } | null) {
  const n = (p.photo_ids ?? []).length;
  const kb: any[] = [];
  if (n > 1) kb.push([{ text: "◀", callback_data: `card:${p.sku}:${(i - 1 + n) % n}:e` }, { text: `📷 ${i + 1}/${n}`, callback_data: `alb:${p.sku}` }, { text: "▶", callback_data: `card:${p.sku}:${(i + 1) % n}:e` }]);
  kb.push([held?.mine ? { text: "📦 Buyurtmamni ko'rish", callback_data: "myo" } : held ? { text: "🔒 Band — to'lov kutilmoqda", callback_data: `ord:${p.sku}` } : { text: "🛒 Buyurtma berish", callback_data: `ord:${p.sku}`, style: "success" }]);
  kb.push([{ text: "💬 Narx taklif qilish", callback_data: `off:${p.sku}` }, { text: "📋 Xususiyatlar", callback_data: `spec:${p.sku}` }]);
  if (p.category === "laptop") kb.push([{ text: "⚖️ Solishtirish", callback_data: `cmp:${p.sku}` }, p.video_id ? { text: "🎥 Video", callback_data: `vid:${p.sku}` } : { text: "📤 Ulashish", url: `https://t.me/share/url?url=${encodeURIComponent("https://t.me/noutgo_robot?start=" + p.sku)}&text=${encodeURIComponent(short(p) + " — noutgo")}` }]);
  kb.push(...(await appRow("🛍 Ilovada ko'rish", `#p=${p.sku}`)));
  kb.push([{ text: "⬅️ Katalog", callback_data: "cat" }]);
  return { inline_keyboard: kb };
}
async function showCard(chat: number, uid: number, sku: string, i = 0, editMsg?: number) {
  const p = await bySku(sku);
  if (!p) return send(chat, "Bu mahsulot topilmadi.");
  if (gone(p)) return soldNote(chat, p);
  if (p.status !== "available") return send(chat, p.status === "sold" ? "Bu mahsulot sotilgan 🙏 Boshqa modellarni ko'ring." : "Bu noutbuk hali sotuvga chiqmagan — tez orada kanalda e'lon qilamiz. Hozircha sotuvdagilarni ko'ring 👇", { reply_markup: { inline_keyboard: [[{ text: "💻 Katalog", callback_data: "cat" }]] } });
  const h = await activeOrder(p.id), held = h ? { mine: h.user_id === uid } : null;
  const caption = await cardCaption(p, uid, held ? heldNote(held.mine) : ""), kb = await cardKb(p, i, held);
  const photo = (p.photo_ids ?? [])[i];
  if (editMsg && photo) return tg("editMessageMedia", { chat_id: chat, message_id: editMsg, media: { type: "photo", media: photo, caption, parse_mode: "HTML" }, reply_markup: kb });
  await log("bot", "view", uid, p.id, { sku });
  if (photo) return tg("sendPhoto", { chat_id: chat, photo, caption, parse_mode: "HTML", reply_markup: kb });
  return send(chat, caption, { reply_markup: kb });
}
async function showSpec(chat: number, sku: string) {
  const p = await bySku(sku); if (!p) return; if (gone(p)) return soldNote(chat, p);
  const row = (k: string, v: unknown) => (v ? `<tr><td>${k}</td><td>${esc(v)}</td></tr>` : "");
  const html = `<h3>📋 ${esc(p.model)}</h3><table bordered striped>${row("Protsessor", p.cpu)}${row("RAM", p.ram_gb ? p.ram_gb + "GB" : "")}${row("SSD", p.ssd)}${row("Ekran", p.screen)}${row("Grafika", p.gpu)}${row("Rang", p.color)}${row("Batareya", p.battery_pct ? p.battery_pct + "%" : "")}${row("Holati", p.cond_score)}${row("Kamchilik", p.defects)}${row("Izoh", p.description)}${row("Narx", priceTxt(p))}</table>`;
  const fb = `<b>📋 ${esc(p.model)}</b>\n` + [["Protsessor", p.cpu], ["RAM", p.ram_gb ? p.ram_gb + "GB" : ""], ["SSD", p.ssd], ["Ekran", p.screen], ["Grafika", p.gpu], ["Holati", p.cond_score], ["Kamchilik", p.defects], ["Narx", priceTxt(p)]].filter((x) => x[1]).map(([k, v]) => `${k}: ${esc(v)}`).join("\n");
  return rich(chat, html, fb, { inline_keyboard: [[{ text: "🛒 Buyurtma berish", callback_data: `ord:${p.sku}`, style: "success" }], [{ text: "⬅️ Kartaga qaytish", callback_data: `card:${p.sku}:0` }, { text: "💻 Katalog", callback_data: "cat" }]] });
}

// ------------------------------------------------------------------ offers
async function askOffer(chat: number, uid: number, sku: string) {
  const p = await bySku(sku); if (gone(p)) return soldNote(chat, p); if (!p?.price_usd) return send(chat, "Bu mahsulot narxi bo'yicha admin bilan kelishiladi: @noutgo");
  const s = await session(uid); s.step = { t: "offer", sku }; await setSession(uid, s);
  const o = [5, 10, 20, 30].map((d) => p.price_usd - d);
  return send(chat, `💬 <b>${esc(short(p))}</b> — ${p.price_usd}$.\nQancha taklif qilasiz? Tugmani bosing yoki summani yozing (masalan: ${p.price_usd - 15}).`,
    { reply_markup: { inline_keyboard: [o.slice(0, 2).map((v) => ({ text: v + "$", callback_data: `bid:${sku}:${v}` })), o.slice(2).map((v) => ({ text: v + "$", callback_data: `bid:${sku}:${v}` })), [{ text: "⬅️ Kartaga qaytish", callback_data: `card:${sku}:0` }]] } });
}
async function bid(chat: number, from: any, sku: string, v: number) {
  const p = await bySku(sku); if (!p?.price_usd) return; if (gone(p)) return soldNote(chat, p);
  const uid = from.id, s = await session(uid);
  s.step = null; s.rounds = s.rounds ?? {}; s.rounds[sku] = (s.rounds[sku] ?? 0) + 1; s.deals = s.deals ?? {};
  const { data: off } = await db.from("offers").insert({ product_id: p.id, user_id: uid, amount_usd: v, round: s.rounds[sku] }).select("id").single();
  await log("bot", "offer", uid, p.id, { v });
  const order = { inline_keyboard: [[{ text: "🛒 Buyurtma berish", callback_data: `ord:${sku}`, style: "success" }]] };
  if (v >= p.price_usd) { s.deals[sku] = p.price_usd; await setSession(uid, s); await db.from("offers").update({ decision: "accepted", decided_by: "bot", final_usd: p.price_usd }).eq("id", off!.id); return send(chat, `🤝 Kelishdik — ${p.price_usd}$!`, { reply_markup: order }); }
  if (p.floor_usd && v >= p.floor_usd) {
    if (s.rounds[sku] === 1) {
      const c = Math.min(p.price_usd, Math.ceil(((v + p.price_usd) / 2) / 5) * 5);
      s.counters = s.counters ?? {}; s.counters[sku] = c;
      await setSession(uid, s); await db.from("offers").update({ decision: "countered", decided_by: "bot", final_usd: c }).eq("id", off!.id);
      return send(chat, `Taklifingiz uchun rahmat! ${v}$ ga bera olmaymiz, lekin siz uchun <b>${c}$</b> qilib berishimiz mumkin.`, { reply_markup: { inline_keyboard: [[{ text: `✅ ${c}$ ga roziman`, callback_data: `acc:${sku}:${c}`, style: "success" }], [{ text: "💬 Boshqa narx", callback_data: `off:${sku}` }, { text: "💻 Arzonroq", callback_data: `bud:0:${p.price_usd}` }]] } });
    }
    s.deals[sku] = v; await setSession(uid, s); await db.from("offers").update({ decision: "accepted", decided_by: "bot", final_usd: v }).eq("id", off!.id);
    return send(chat, `🤝 Mayli, ${v}$ — kelishdik! Narx 2 soat saqlanadi.`, { reply_markup: order });
  }
  await setSession(uid, s);
  await send(chat, `Taklifingizni adminga yubordim 🙏 Javob shu yerga keladi.`);
  return send(ADMIN, `💬 <b>Narx taklifi</b>${(await live()) ? "" : " (test)"}\n${who(from)}\n${esc(p.model)}\nRo'yxatda: ${p.price_usd}$${p.floor_usd ? ` · chegara ${p.floor_usd}$` : " · chegara belgilanmagan"}\nTaklif: <b>${v}$</b>`,
    { reply_markup: offerKb(off!.id, v) });
}

// ------------------------------------------------------------------ order: delivery choice
async function startOrder(chat: number, from: any, sku: string) {
  const p = await bySku(sku);
  if (!p || p.status !== "available") return send(chat, "Kechirasiz, bu mahsulot hozir mavjud emas.");
  const rate = await num("usd_rate", 12000), list = usdOf(p, rate);
  if (!list) return send(chat, "Bu mahsulotni @noutgo orqali buyurtma qiling 🙏");
  if (await activeOrder(p.id)) return send(chat, p.category === "laptop" ? "Bu noutbuk hozir boshqa mijoz uchun band qilingan. Boshqa modellarni ko'rasizmi?" : "Bu mahsulotga hozir boshqa buyurtma bor — birozdan keyin urinib ko'ring yoki @noutgo ga yozing.", { reply_markup: { inline_keyboard: [[{ text: "💻 Katalog", callback_data: "cat" }]] } });
  const s = await session(from.id);
  s.cart = { sku, price: Math.min(s.deals?.[sku] ?? list, list) }; s.step = null; await setSession(from.id, s);
  return send(chat, `🛒 <b>${esc(short(p))}</b> — ${priceTxt(p)}\nQanday olasiz?`, { reply_markup: { inline_keyboard: [[{ text: "🏠 O'zim olib ketaman (Yunusobod)", callback_data: "dl:p" }], [{ text: "🚚 BTS orqali yetkazish", callback_data: "dl:b" }], [{ text: "⬅️ Kartaga qaytish", callback_data: `card:${sku}:0` }]] } });
}
async function pickupInfo(chat: number) {
  const loc = JSON.parse((await setting("shop_location")) || "null");
  const addr = (await setting("address_text")) || "Toshkent, Yunusobod 15-mavze, Mirzoobod ko'chasi, 13-uy";
  if (loc) await tg("sendVenue", { chat_id: chat, latitude: loc.latitude, longitude: loc.longitude, title: "noutgo", address: addr });
  return send(chat, `📍 <b>Olib ketish manzili</b>\n${esc(addr)}\n\n📞 ${PHONE}\n🕒 Har kuni, oldindan kelishilgan vaqtda (biz do'kon emasmiz — uydan ishlaymiz)\n\n⚠️ Kelishdan oldin, albatta, qo'ng'iroq qiling yoki @noutgo ga yozing.\n🔍 Noutbukni joyida to'liq tekshirib olasiz: ekran, klaviatura, batareya, portlar.`);
}
async function askPayMode(chat: number, bts = false) {
  const dep = await num("deposit_uzs", 300000);
  if (bts) return send(chat, `💳 <b>To'lov usuli</b>\n\n• <b>Oldindan qisman — ${som(dep)} so'm.</b> Noutbukni BTS'ga topshirib, chekini yuboramiz. BTS ilovasida qabul qilinganini tekshirgach, qolganini to'laysiz.\n• <b>Hozir to'liq to'lash.</b>\n\nℹ️ <a href="${INFO_POST}">To'lov va yetkazish tartibi</a>`,
    { reply_markup: { inline_keyboard: [[{ text: `🔒 Oldindan ${som(dep)} so'm`, callback_data: "pm:deposit", style: "primary" }], [{ text: "💳 To'liq to'lash", callback_data: "pm:full", style: "success" }]] } });
  return send(chat, `💳 <b>To'lov usulini tanlang</b>\n\n• <b>Hozir to'liq to'lash</b> — noutbuk sizga band qilinadi va tayyorlab turiladi.\n• <b>Band qilish uchun ${som(dep)} so'm</b> — sotib olishga aniq qaror qilgan bo'lsangiz, oldindan qisman to'lov qiling: noutbuk boshqaga sotilmaydi, qolgan qismini ko'rib, olib ketishda to'laysiz.\n• <b>Ko'rib, keyin to'lash</b> — kelib tekshirasiz, yoqsa joyida to'laysiz. Bunda noutbuk faqat 3 soatga band qilinadi.`,
    { reply_markup: { inline_keyboard: [[{ text: "💳 Hozir to'liq to'lash", callback_data: "pm:full", style: "success" }], [{ text: `🔒 Band qilish — ${som(dep)} so'm`, callback_data: "pm:deposit", style: "primary" }], [{ text: "🤝 Ko'rib, keyin to'lash", callback_data: "pm:later" }]] } });
}
async function askRegion(chat: number) {
  const kb: any[] = []; for (let i = 0; i < REGIONS.length; i += 2) kb.push(REGIONS.slice(i, i + 2).map((r) => ({ text: r, callback_data: `rg:${REGIONS.indexOf(r)}` })));
  return send(chat, "📍 Viloyatingizni tanlang — keyin tuman va BTS filialini tanlaysiz:", { reply_markup: { inline_keyboard: kb } });
}
async function cities(region: string) {
  const { data } = await db.from("bts_offices").select("city").eq("region", region);
  return [...new Set((data ?? []).map((x: any) => x.city as string))].sort((a, b) => a.localeCompare(b));
}
async function askCity(chat: number, ri: number) {
  const list = await cities(REGIONS[ri]);
  if (!list.length) return send(chat, "Bu viloyatda BTS filiali topilmadi. Boshqa viloyatni tanlang.", { reply_markup: { inline_keyboard: [[{ text: "⬅️ Viloyatlar", callback_data: "dl:b" }]] } });
  const kb: any[] = []; for (let i = 0; i < list.length; i += 2) kb.push(list.slice(i, i + 2).map((c) => ({ text: c, callback_data: `ct:${ri}:${list.indexOf(c)}` })));
  kb.push([{ text: "⬅️ Viloyatlar", callback_data: "dl:b" }]);
  return send(chat, `🏙 <b>${esc(REGIONS[ri])}</b> — shahar yoki tumanni tanlang:`, { reply_markup: { inline_keyboard: kb } });
}
async function askOffice(chat: number, ri: number, ci: number) {
  const city = (await cities(REGIONS[ri]))[ci];
  const { data } = await db.from("bts_offices").select("code,name,address").eq("region", REGIONS[ri]).eq("city", city).order("code");
  const kb = (data ?? []).map((o: any) => [{ text: `${o.name} — ${o.address}`.slice(0, 60), callback_data: `of:${o.code}` }]);
  kb.push([{ text: "⬅️ Tumanlar", callback_data: `rg:${ri}` }]);
  return send(chat, `🏢 <b>${esc(city)}</b> — BTS filialini tanlang:`, { reply_markup: { inline_keyboard: kb } });
}
async function askName(chat: number, from: any) {
  const s = await session(from.id); s.step = { t: "name" }; await setSession(from.id, s);
  return send(chat, "👤 Qabul qiluvchining ismini yozing yoki tugmani bosing:", { reply_markup: { keyboard: [[{ text: `👤 ${from.first_name}` }], [{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } });
}
async function askPhone(chat: number, from: any) {
  const s = await session(from.id); s.step = { t: "phone" }; await setSession(from.id, s);
  return send(chat, "📱 Telefon raqamingizni yuboring — admin va BTS shu raqam orqali bog'lanadi.", { reply_markup: { keyboard: [[{ text: "📱 Raqamni yuborish", request_contact: true }], [{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } });
}

// ------------------------------------------------------------------ order: create
async function createOrder(chat: number, from: any, t: Tester) {
  const s = await session(from.id), c = s.cart; if (!c) return;
  const p = await bySku(c.sku); if (!p) return;
  const r = await num("usd_rate", 12000), base = somOnly(p) ? Number((p as any).price_uzs) : Math.round(c.price * r);
  const pickup = c.delivery === "p";
  const dfee = pickup ? 0 : (String(c.region ?? "").startsWith("Toshkent") ? 30000 : 45000);
  const disc = p.category === "laptop" ? await friendDiscount(from.id) : 0; // the friend bonus is for a first laptop only
  const mode: "full" | "deposit" | "later" = pickup ? (c.pay ?? "full") : (c.pay === "deposit" ? "deposit" : "full");
  const isLive = await live();
  const office = c.office ? (await db.from("bts_offices").select("*").eq("code", c.office).maybeSingle()).data : null;
  const ins = await db.from("orders").insert({
    number: `T-${Date.now().toString(36).toUpperCase()}`, user_id: from.id, product_id: p.id, price_usd: c.price, rate: r, price_uzs: base, delivery: pickup ? "pickup" : "bts",
    region: pickup ? "Toshkent, Yunusobod (olib ketish)" : `${c.region}, ${office?.city ?? ""}`, bts_office: office ? `${office.name} (${office.code}) — ${office.address}` : null,
    delivery_uzs: dfee, total_uzs: base + dfee - disc, name: c.name, phone: c.phone, pay_mode: mode === "later" ? "on_pickup" : mode,
    reserved_until: new Date(Date.now() + (mode === "later" ? 3 : 2) * 3600e3).toISOString(), channel: "bot", is_test: !isLive,
    state: mode === "later" ? "reserved" : "await_pay",
  }).select("id").single();
  if (ins.error) { console.error("order insert", ins.error.message); s.cart = null; await setSession(from.id, s); return send(chat, "Kechirasiz, bu noutbuk hozirgina band qilindi 🙏 Boshqa modellarni ko'ring.", { reply_markup: mainKb(t.role === "admin") }); }
  const id = ins.data.id, uniq = 10 + (id % 90), number = `N-${1000 + id}`;
  const total = base + dfee - disc + uniq;
  const dep = mode === "deposit" ? (await num("deposit_uzs", 300000)) + uniq : 0;
  await db.from("orders").update({ number, total_uzs: total, deposit_uzs: dep }).eq("id", id);
  s.cart = null; s.step = null; s.order = id; await setSession(from.id, s);
  await log("bot", "order", from.id, p.id, { number, total, mode });
  const card = await setting("payment_card"), holder = await setting("payment_card_name");
  const payNow = mode === "deposit" ? dep : mode === "full" ? total : 0;
  const lines: [string, string][] = [
    ["Mahsulot", esc(p.model)], ["Narx", `${c.price}$ = ${som(base)} so'm`],
    ["Yetkazish", pickup ? "O'zi olib ketadi — bepul" : `BTS: ${esc(office?.name ?? c.region)} — ${som(dfee)} so'm`],
    ...(disc ? [["Taklif chegirmasi", `−${som(disc)} so'm`] as [string, string]] : []),
    ["Qabul qiluvchi", `${esc(c.name)} · ${esc(c.phone)}`], ["<b>Jami</b>", `<b>${som(total)} so'm</b>`],
    ...(mode === "deposit" ? [["Hozir to'lov", `<b>${som(dep)} so'm</b>`], [pickup ? "Olib ketishda" : "BTS cheki kelgach", `${som(total - dep)} so'm`]] as [string, string][] : []),
    ...(mode === "later" ? [["To'lov", "Olib ketishda, ko'rib bo'lgach"]] as [string, string][] : []),
  ];
  const html = `<h3>🧾 Buyurtma #${number}</h3><table bordered striped>${lines.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join("")}</table>` +
    (office ? `<p>🏢 BTS filiali: ${esc(office.name)} (${esc(office.code)}), ${esc(office.address)} · ${esc(office.hours ?? "")}</p>` : "") +
    (payNow ? (card ? `<blockquote>💳 Karta: <b>${esc(card)}</b>${holder ? "<br>" + esc(holder) : ""}</blockquote><p>Iltimos, <b>aynan ${som(payNow)} so'm</b> o'tkazing — oxiridagi ${uniq} so'm to'lovingizni tez topish uchun. Noutbuk 2 soatga band qilindi.</p>` : `<blockquote>💳 Karta raqamini admin tez orada yuboradi.</blockquote>`) : `<p>🔒 Noutbuk siz uchun <b>3 soatga</b> band qilindi. Kelishdan oldin qo'ng'iroq qiling: ${PHONE}</p>`) +
    `<p>ℹ️ <a href="${INFO_POST}">To'lov va yetkazish tartibi</a></p>` +
    (isLive ? "" : "<p><i>🧪 Test buyurtma — haqiqiy sotuvga ta'sir qilmaydi.</i></p>");
  const fb = `🧾 Buyurtma #${number}\n` + lines.map(([a, b]) => `${a.replace(/<[^>]+>/g, "")}: ${b.replace(/<[^>]+>/g, "")}`).join("\n") + (payNow && card ? `\n\n💳 Karta: ${card}\nAynan ${som(payNow)} so'm o'tkazing.` : "");
  const kb: any[] = [];
  if (payNow) {
    if (card) kb.push([{ text: "📋 Karta raqamini nusxalash", copy_text: { text: card.replace(/\s/g, "") } }]);
    kb.push([{ text: "✅ To'ladim, chek yuboraman", callback_data: `paid:${id}`, style: "success" }]);
  }
  kb.push([{ text: "❌ Bekor qilish", callback_data: `can:${id}`, style: "danger" }]);
  await send(chat, "🧾 Buyurtmangiz tayyor:", { reply_markup: mainKb(t.role === "admin") });
  await rich(chat, html, fb, { inline_keyboard: kb }, FX.fire);
  const cu = (await db.from("customers").select("referred_by").eq("user_id", from.id).maybeSingle()).data;
  await send(ADMIN, `🔔 <b>Yangi buyurtma #${number}</b>${isLive ? "" : " (test)"}\n${who(from)} · ${esc(c.phone)}\n${esc(p.model)} — ${c.price}$${c.price < p.price_usd ? ` (ro'yxatda ${p.price_usd}$)` : ""}\n${pickup ? "🏠 Olib ketish" : "🚚 BTS: " + esc(office?.name ?? "") + ", " + esc(office?.city ?? c.region)}\nTo'lov: ${mode === "full" ? "to'liq oldindan" : mode === "deposit" ? `band uchun ${som(dep)} so'm` : "ko'rib, keyin (3 soat band)"}\nJami: <b>${som(total)} so'm</b>${disc ? ` (taklif chegirmasi ${som(disc)})` : ""}${cu?.referred_by ? `\n👥 Taklif qilgan: ID ${cu.referred_by}` : ""}` + (payNow && !card ? "\n\n⚠️ To'lov kartasi kiritilmagan: /card 8600123412341234 Ism Familiya" : ""),
    { reply_markup: { inline_keyboard: [[{ text: "📋 Buyurtmani boshqarish", callback_data: `aord:${id}` }]] } });
}

// ------------------------------------------------------------------ payment receipt
async function readReceipt(fileId: string, mime: string) {
  if (!GEMINI) return null;
  try {
    const f = await tg("getFile", { file_id: fileId }); if (!f.ok) return null;
    const bytes = new Uint8Array(await (await fetch(`https://api.telegram.org/file/bot${BOT}/${f.result.file_path}`)).arrayBuffer());
    let b64 = ""; for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const model = await setting("gemini_model", "gemini-3.1-flash-lite");
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: mime, data: btoa(b64) } }, { text: 'Bank/payment app transfer receipt from Uzbekistan. Return ONLY JSON: {"amount_uzs": number|null, "receiver_last4": "1234"|null, "datetime": string|null, "txn_id": string|null}' }] }], generationConfig: { responseMimeType: "application/json", temperature: 0 } }),
    });
    return JSON.parse((await r.json()).candidates?.[0]?.content?.parts?.[0]?.text ?? "null");
  } catch (e) { console.error("receipt read", e); return null; }
}
async function onReceipt(chat: number, from: any, m: any, orderId: number) {
  const { data: o } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
  const balance = !!o && Number(o.paid_uzs) > 0 && due(o) > 0 && ["paid", "reserved", "ready", "shipped", "delivered"].includes(o.state);
  const late = !!o && !balance && latePayable(o);
  if (!o || o.user_id !== from.id || !(["await_pay", "rejected"].includes(o.state) || balance || late)) return send(chat, "Bu buyurtma uchun chek kutilmayapti.");
  if (late && !(await claimLate(db, o))) return send(chat, "😔 Kechirasiz, bu noutbuk endi band yoki sotilgan. To'lovingiz bo'yicha @noutgo ga yozing — albatta hal qilamiz.");
  const unclaim = () => late ? db.from("orders").update({ state: "expired", updated_at: o.updated_at }).eq("id", o.id).eq("state", "checking") : null;
  const expect = balance ? due(o) : o.pay_mode === "deposit" ? Number(o.deposit_uzs) : Number(o.total_uzs);
  const photo = m.photo ? m.photo[m.photo.length - 1] : null, doc = m.document ?? null;
  const fileId = photo?.file_id ?? doc?.file_id, uniq = photo?.file_unique_id ?? doc?.file_unique_id;
  const mime = photo ? "image/jpeg" : (doc?.mime_type ?? "application/pdf");
  const dup = await db.from("payments").insert({ order_id: o.id, amount_uzs: expect, receipt_file_id: fileId, receipt_hash: uniq }).select("id").single();
  if (dup.error) { await unclaim(); return send(chat, "⚠️ Bu chek avval yuborilgan. Iltimos, shu to'lovning o'z chekini yuboring."); }
  await send(chat, "🔎 Chekni tekshiryapman…");
  const res = await readReceipt(fileId, mime);
  const card = (await setting("payment_card")).replace(/\D/g, "");
  const amountOk = res?.amount_uzs != null ? Math.abs(Number(res.amount_uzs) - expect) < 1 : null;
  const cardOk = res?.receiver_last4 && card ? card.endsWith(String(res.receiver_last4)) : null;
  if (res?.txn_id) {
    const { data: same } = await db.from("payments").select("id").neq("id", dup.data.id).contains("check_result", { txn_id: res.txn_id }).limit(1);
    if (same?.length) { await db.from("payments").update({ state: "duplicate", check_result: res }).eq("id", dup.data.id); await unclaim(); return send(chat, "⚠️ Bu tranzaksiya avval ishlatilgan. Admin bilan bog'laning: @noutgo"); }
  }
  await db.from("payments").update({ check_result: res }).eq("id", dup.data.id);
  if (!balance) await db.from("orders").update({ state: "checking", updated_at: new Date().toISOString() }).eq("id", o.id);
  const s = await session(from.id); s.step = null; await setSession(from.id, s);
  const mark = (v: boolean | null) => (v === true ? "✅ mos" : v === false ? "❌ mos emas" : "❔ aniqlanmadi");
  await send(chat, amountOk === false ? `⚠️ Chekdagi summa (${som(Number(res.amount_uzs))} so'm) kutilgan summadan farq qiladi (${som(expect)} so'm). Admin tekshiradi.` : "✅ Chek qabul qilindi. Admin to'lov tushganini tasdiqlashi bilan sizga xabar beraman (odatda 5–15 daqiqa).");
  await tg(photo ? "sendPhoto" : "sendDocument", {
    chat_id: ADMIN, [photo ? "photo" : "document"]: fileId, parse_mode: "HTML",
    caption: `🧾 <b>Chek — #${o.number}</b>${o.is_test ? " (test)" : ""}\n${balance ? "Qolgan to'lov" : o.pay_mode === "deposit" ? "Oldindan to'lov" : "To'liq to'lov"}: <b>${som(expect)} so'm</b>\nSumma: ${mark(amountOk)}${res?.amount_uzs ? ` (${som(Number(res.amount_uzs))})` : ""}\nKarta: ${mark(cardOk)}${res?.receiver_last4 ? ` (…${esc(res.receiver_last4)})` : ""}${late ? "\n⌛ Band qilish muddati o'tgandan keyin to'langan — noutbuk yana shu buyurtmaga band qilindi." : ""}\n\nBank ilovangizda pul tushganini tekshirib, tasdiqlang.`,
    reply_markup: { inline_keyboard: [[{ text: "✅ To'lovni tasdiqlash", callback_data: `pok:${o.id}`, style: "success" }, { text: "❌ Rad etish", callback_data: `pno:${o.id}`, style: "danger" }]] },
  });
}

// ------------------------------------------------------------------ order lifecycle (shared by admin actions)
async function setState(o: any, state: string, extra: Record<string, unknown> = {}) {
  await db.from("orders").update({ state, updated_at: new Date().toISOString(), ...extra }).eq("id", o.id);
  await log("bot", "status", o.user_id, o.product_id, { number: o.number, state });
}
async function confirmPayment(o: any, adminId: number) {
  const now = new Date().toISOString();
  await db.from("payments").update({ state: "confirmed", confirmed_by: adminId, decided_at: now }).eq("order_id", o.id).eq("state", "pending");
  if (o.pay_mode === "deposit" && o.delivery === "bts") {
    await setState(o, "paid", { paid_uzs: o.deposit_uzs, reserved_until: null });
    await log("bot", "paid", o.user_id, o.product_id, { number: o.number, deposit: o.deposit_uzs });
    await send(o.user_id, `✅ <b>Oldindan to'lov qabul qilindi — #${o.number}</b>\n\nNoutbukni BTS'ga topshirib, chek rasmini shu yerga yuboramiz. BTS ilovasida qabul qilinganini tekshirgach, qolgan <b>${som(o.total_uzs - o.deposit_uzs)} so'm</b>ni to'laysiz.\n\nℹ️ <a href="${INFO_POST}">To'lov tartibi</a>`, { message_effect_id: FX.like, link_preview_options: { is_disabled: true } });
  } else if (o.pay_mode === "deposit") {
    await setState(o, "reserved", { paid_uzs: o.deposit_uzs, reserved_until: null });
    await log("bot", "paid", o.user_id, o.product_id, { number: o.number, deposit: o.deposit_uzs });
    await send(o.user_id, `🔒 <b>Band qilish to'lovi qabul qilindi — #${o.number}</b>\nNoutbuk faqat siz uchun saqlanadi.\nQolgan <b>${som(o.total_uzs - o.deposit_uzs)} so'm</b>ni olib ketishda, ko'rib bo'lgach to'laysiz.\n\nKelishdan oldin qo'ng'iroq qiling: ${PHONE}`);
  } else {
    await setState(o, o.delivery === "pickup" ? "ready" : "paid", { paid_uzs: o.total_uzs, reserved_until: null });
    await log("bot", "paid", o.user_id, o.product_id, { number: o.number });
    await send(o.user_id, `✅ <b>To'lov qabul qilindi — buyurtma #${o.number} tasdiqlandi!</b>\n\n${o.delivery === "pickup" ? `Noutbuk tayyor. Kelishdan oldin qo'ng'iroq qiling: ${PHONE}` : "Noutbukni BTS'ga topshiramiz va trek raqamini rasm bilan yuboramiz."}\n\nRahmat, noutgo'ni tanlaganingiz uchun! 🙏`, { message_effect_id: FX.party });
  }
  if (!o.is_test) await markSold(o.product_id, o.pay_mode === "deposit" ? "reserved" : "sold");
}
async function confirmBalance(o: any, adminId: number) {
  const now = new Date().toISOString();
  await db.from("payments").update({ state: "confirmed", confirmed_by: adminId, decided_at: now }).eq("order_id", o.id).eq("state", "pending");
  await db.from("orders").update({ paid_uzs: o.total_uzs, updated_at: now }).eq("id", o.id);
  await log("bot", "paid", o.user_id, o.product_id, { number: o.number, balance: due(o) });
  if (!o.is_test) await markSold(o.product_id, "sold");
  await sticker(o.user_id, "🎉");
  await send(o.user_id, `✅ <b>#${o.number}: to'lov to'liq qabul qilindi.</b>\nRahmat! Noutbukni olganingizdan so'ng «✅ Qabul qildim» tugmasini bosing.`, { message_effect_id: FX.party, reply_markup: ["shipped", "delivered", "ready"].includes(o.state) ? { inline_keyboard: [[{ text: "✅ Qabul qildim", callback_data: `rcv:${o.id}`, style: "success" }]] } : undefined });
}
async function sendTracking(o: any, track: string, photo?: string) {
  await setState(o, "shipped", { track_number: track, track_photo: photo ?? null, shipped_at: new Date().toISOString() });
  const left = due(o), card = await setting("payment_card"), holder = await setting("payment_card_name");
  const text = `🚚 <b>Buyurtmangiz #${o.number} BTS'ga topshirildi!</b>\nTrek raqami: <code>${esc(track)}</code>\n${o.bts_office ? `🏢 Filial: ${esc(o.bts_office)}\n` : ""}` +
    (left ? `\n💳 <b>Qolgan to'lov: ${som(left)} so'm.</b>\nBTS ilovasida qabul qilinganini tekshirib, ${card ? `<code>${esc(card.replace(/\s/g, ""))}</code>${holder ? " (" + esc(holder) + ")" : ""} kartasiga` : "kartaga"} o'tkazing va chekini yuboring.\n` : "") +
    `\nFilialga yetganda pasport bilan oling, so'ng «✅ Qabul qildim» tugmasini bosing.`;
  const kb = { inline_keyboard: [[{ text: "📋 Trek raqami", copy_text: { text: track } }, ...(left && card ? [{ text: "📋 Karta", copy_text: { text: card.replace(/\s/g, "") } }] : [])], ...(left ? [[{ text: `📎 Qolgan to'lov chekini yuborish`, callback_data: `paid:${o.id}`, style: "primary" }]] : []), [{ text: "✅ Qabul qildim", callback_data: `rcv:${o.id}`, style: "success" }]] };
  if (photo) await tg("sendPhoto", { chat_id: o.user_id, photo, caption: text, parse_mode: "HTML", reply_markup: kb });
  else await send(o.user_id, text, { reply_markup: kb });
}
async function handOver(o: any) {
  await setState(o, "delivered", { paid_uzs: o.total_uzs });
  await send(o.user_id, `🤝 #${o.number}: noutbuk sizga topshirildi. Kafolat bugundan 2 hafta.\nIltimos, qabul qilganingizni tasdiqlang:`, { reply_markup: { inline_keyboard: [[{ text: "✅ Qabul qildim", callback_data: `rcv:${o.id}`, style: "success" }]] } });
}
async function adminOrderCard(chat: number, id: number) {
  const { data: o } = await db.from("orders").select("*,products(model)").eq("id", id).maybeSingle(); if (!o) return send(chat, "Topilmadi");
  const { data: c } = await db.from("customers").select("first_name,username,phone,referred_by,ref_code").eq("user_id", o.user_id).maybeSingle();
  const kb: any[] = [];
  const pend = (await db.from("payments").select("id").eq("order_id", o.id).eq("state", "pending").limit(1)).data?.length;
  if (o.state === "checking" || (pend && due(o) > 0)) kb.push([{ text: o.state === "checking" ? "✅ To'lovni tasdiqlash" : "✅ Qolgan to'lovni tasdiqlash", callback_data: `pok:${o.id}`, style: "success" }, { text: "❌ Rad etish", callback_data: `pno:${o.id}`, style: "danger" }]);
  if (o.delivery === "bts" && o.state === "paid") kb.push([{ text: "🚚 Trek qo'shish (rasm bilan)", callback_data: `atr:${o.id}`, style: "primary" }]);
  if (o.delivery === "pickup" && ["ready", "reserved"].includes(o.state)) kb.push([{ text: "🤝 Topshirildi (to'liq to'landi)", callback_data: `aho:${o.id}`, style: "success" }]);
  if (o.state === "shipped") kb.push([{ text: "📬 Yetkazildi deb belgilash", callback_data: `adl:${o.id}` }]);
  if (["await_pay", "reserved", "checking", "rejected"].includes(o.state)) kb.push([{ text: "❌ Buyurtmani bekor qilish", callback_data: `acn:${o.id}`, style: "danger" }]);
  const mode = o.pay_mode === "deposit" ? `band ${som(o.deposit_uzs)} / jami ${som(o.total_uzs)}` : o.pay_mode === "on_pickup" ? `olib ketishda ${som(o.total_uzs)}` : `to'liq ${som(o.total_uzs)}`;
  return send(chat, `📋 <b>#${o.number}</b>${o.is_test ? " 🧪" : ""} · ${ST[o.state] ?? o.state}\n${esc(o.products?.model)}\n👤 ${esc(o.name)} · ${esc(o.phone)}${c?.username ? " · @" + esc(c.username) : ""} (ID ${o.user_id})\n${o.delivery === "pickup" ? "🏠 Olib ketish" : "🚚 " + esc(o.bts_office ?? o.region)}\n💳 ${mode} so'm · to'langan ${som(o.paid_uzs ?? 0)}\n${o.track_number ? "📦 Trek: " + esc(o.track_number) + "\n" : ""}${c?.referred_by ? "👥 Taklif qilgan: ID " + c.referred_by + "\n" : ""}🕒 ${new Date(o.created_at).toLocaleString("ru-RU", { timeZone: "Asia/Tashkent" })}`, { reply_markup: { inline_keyboard: kb } });
}

// ------------------------------------------------------------------ lists
async function myOrders(chat: number, uid: number) {
  const { data } = await db.from("orders").select("id,number,state,total_uzs,paid_uzs,pay_mode,updated_at,is_test,track_number,delivery,products(model)").eq("user_id", uid).order("id", { ascending: false }).limit(5);
  if (!data?.length) return send(chat, "📦 Hozircha buyurtma yo'q.", { reply_markup: { inline_keyboard: [[{ text: "💻 Katalog", callback_data: "cat" }]] } });
  const kb: any[] = [];
  for (const o of data as any[]) {
    if (["await_pay", "rejected"].includes(o.state)) kb.push([{ text: `💳 #${o.number}: to'lov chekini yuborish`, callback_data: `paid:${o.id}` }]);
    else if (latePayable(o)) kb.push([{ text: `💳 #${o.number}: to'lagan edim — chek yuborish`, callback_data: `paid:${o.id}` }]);
    else if (Number(o.paid_uzs) > 0 && due(o) > 0 && ["paid", "shipped", "delivered"].includes(o.state) && o.delivery === "bts") kb.push([{ text: `💳 #${o.number}: qolgan ${som(due(o))} so'm`, callback_data: `paid:${o.id}`, style: "primary" }]);
    if (["shipped", "delivered"].includes(o.state)) kb.push([{ text: `✅ #${o.number}: qabul qildim`, callback_data: `rcv:${o.id}`, style: "success" }]);
  }
  return send(chat, "📦 <b>Buyurtmalaringiz</b>\n\n" + (data as any[]).map((o) => `#${o.number}${o.is_test ? " (test)" : ""} — ${esc(o.products?.model ?? "")}\n${som(o.total_uzs)} so'm · ${ST[o.state] ?? o.state}${o.track_number ? `\nTrek: <code>${esc(o.track_number)}</code>` : ""}`).join("\n\n"), kb.length ? { reply_markup: { inline_keyboard: kb } } : {});
}
async function referral(chat: number, from: any) {
  await customer(from);
  const code = await refCode(from);
  const bonus = await num("ref_friend_uzs", 100000), reward = await num("ref_reward_uzs", 150000);
  const { data: refs } = await db.from("referrals").select("state").eq("referrer_id", from.id);
  const joined = refs?.length ?? 0, bought = (refs ?? []).filter((r: any) => ["bought", "earned", "paid"].includes(r.state)).length;
  const link = `https://t.me/noutgo_robot?start=ref_${code}`;
  const html = `<h3>🎁 Do'stingizni olib keling</h3><table bordered striped><tr><td>Do'stingiz</td><td><b>${som(bonus)} so'm</b> chegirma (birinchi noutbukka)</td></tr><tr><td>Siz</td><td><b>${som(reward)} so'm</b> — har bir xarid qilgan do'st uchun, kartangizga</td></tr></table><p>Havolangiz: ${esc(link)}</p><p>Qo'shilganlar: <b>${joined}</b> · Xarid qilganlar: <b>${bought}</b></p><p><i>Mukofot do'stingiz noutbukni olib, 14 kun ichida qaytarmasa beriladi. Faqat yangi mijozlar hisoblanadi.</i></p>`;
  return rich(chat, html, `🎁 Havolangiz: ${link}\nDo'stingiz ${som(bonus)} so'm chegirma oladi, siz ${som(reward)} so'm.`, { inline_keyboard: [[{ text: "📋 Havolani nusxalash", copy_text: { text: link } }], [{ text: "📤 Do'stga taklifnoma yuborish", switch_inline_query_chosen_chat: { query: "ref", allow_user_chats: true, allow_group_chats: true }, style: "primary" }]] });
}
async function compareMenu(chat: number, a: string) {
  const list = await products("laptop");
  if (!a) return send(chat, "⚖️ Birinchi noutbukni tanlang:", { reply_markup: { inline_keyboard: list.map((p) => [{ text: `${dot(p)} ${short(p)} — ${p.price_usd}$`, callback_data: `cmp:${p.sku}` }]) } });
  return send(chat, "⚖️ Qaysi model bilan solishtiramiz?", { reply_markup: { inline_keyboard: list.filter((p) => p.sku !== a).map((p) => [{ text: `${dot(p)} ${short(p)} — ${p.price_usd}$`, callback_data: `cmpw:${a}:${p.sku}` }]) } });
}
async function compare(chat: number, a: string, b: string) {
  const [p, q] = [await bySku(a), await bySku(b)]; if (!p || !q) return; if (gone(p)) return soldNote(chat, p); if (gone(q)) return soldNote(chat, q);
  if (p.category !== "laptop" || q.category !== "laptop") return send(chat, "⚖️ Solishtirish faqat noutbuklar uchun.", { reply_markup: { inline_keyboard: [[{ text: "⚖️ Noutbuklarni solishtirish", callback_data: "cmp:" }]] } });
  const r = (k: string, x: unknown, y: unknown) => `<tr><td>${k}</td><td>${esc(x ?? "—")}</td><td>${esc(y ?? "—")}</td></tr>`;
  const html = `<h3>⚖️ Solishtirish</h3><table bordered striped><tr><th></th><th>${esc(short(p))}</th><th>${esc(short(q))}</th></tr>${r("Narx", priceTxt(p), priceTxt(q))}${r("Protsessor", p.cpu, q.cpu)}${r("RAM", p.ram_gb + "GB", q.ram_gb + "GB")}${r("SSD", p.ssd, q.ssd)}${r("Ekran", p.screen, q.screen)}${r("Grafika", p.gpu, q.gpu)}${r("Batareya", p.battery_pct ? p.battery_pct + "%" : null, q.battery_pct ? q.battery_pct + "%" : null)}${r("Holati", p.cond_score, q.cond_score)}${r("Kamchilik", p.defects ?? "yo'q", q.defects ?? "yo'q")}</table>`;
  return rich(chat, html, `${short(p)}: ${p.price_usd}$ · ${short(q)}: ${q.price_usd}$`, { inline_keyboard: [[{ text: "🛒 " + short(p), callback_data: `ord:${p.sku}`, style: "success" }, { text: "🛒 " + short(q), callback_data: `ord:${q.sku}`, style: "success" }], [{ text: "⬅️ Katalog", callback_data: "cat" }]] });
}
function budget(chat: number) {
  return send(chat, "💰 Qaysi narx oralig'idagi noutbuk kerak?", { reply_markup: { inline_keyboard: [[{ text: "250$ gacha", callback_data: "bud:0:250" }, { text: "250–350$", callback_data: "bud:250:350" }], [{ text: "350$ dan yuqori", callback_data: "bud:350:99999" }, { text: "Barcha noutbuklar", callback_data: "bud:0:99999" }]] } });
}

// ------------------------------------------------------------------ admin
async function stats(chat: number) {
  const since = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
  const cnt = async (source: string, kind: string, d: number) => (await db.from("events").select("*", { count: "exact", head: true }).eq("source", source).eq("kind", kind).gte("at", since(d))).count ?? 0;
  const row = async (label: string, s: string, k: string) => `<tr><td>${label}</td><td>${await cnt(s, k, 1)}</td><td>${await cnt(s, k, 7)}</td></tr>`;
  const members = (await tg("getChatMemberCount", { chat_id: CHANNEL })).result;
  const html = `<h3>📊 noutgo statistikasi</h3><p>Kanal obunachilari: <b>${members ?? "?"}</b></p><table bordered striped><tr><th>Ko'rsatkich</th><th>24 soat</th><th>7 kun</th></tr>${await row("Kanalga qo'shildi", "channel", "join")}${await row("Kanaldan chiqdi", "channel", "leave")}${await row("Kanal postlari", "channel", "post")}${await row("Izohlar", "group", "comment")}${await row("Biznes chat xabarlari", "business", "message")}${await row("Bot: /start", "bot", "start")}${await row("Taklif orqali kelgan", "bot", "referral")}${await row("Ko'rishlar (bot)", "bot", "view")}${await row("Ko'rishlar (ilova)", "app", "view")}${await row("Narx takliflari", "bot", "offer")}${await row("Buyurtmalar", "bot", "order")}${await row("To'lov tasdiqlandi", "bot", "paid")}${await row("Fikrlar", "bot", "feedback")}</table>`;
  return rich(chat, html, "📊 Statistika", { inline_keyboard: await appRow("📊 To'liq panel (ilova)", "#admin") });
}
async function adminOrders(chat: number) {
  const { data } = await db.from("orders").select("id,number,state,total_uzs,name,is_test").order("id", { ascending: false }).limit(10);
  if (!data?.length) return send(chat, "Buyurtmalar yo'q.");
  return send(chat, "📦 <b>Oxirgi buyurtmalar</b> — boshqarish uchun tanlang:", { reply_markup: { inline_keyboard: [...(data as any[]).map((o) => [{ text: `#${o.number}${o.is_test ? " 🧪" : ""} · ${(ST[o.state] ?? o.state).replace(/^\S+\s/, "")} · ${o.name ?? ""}`.slice(0, 60), callback_data: `aord:${o.id}` }]), ...(await appRow("📊 Panelda ochish", "#admin"))] } });
}
async function adminCommand(chat: number, cmd: string, arg: string): Promise<boolean> {
  if (cmd === "/neworder") {
    const p = arg ? await bySku(arg.trim().split(/\s+/)[0].toUpperCase()) : null;
    if (!p) { await send(chat, "Foydalanish: <code>/neworder SKU</code> (SKU — /stock dan). Mijozga yuboriladigan buyurtma tugmasi tayyorlanadi."); return true; }
    if (p.status !== "available") { await send(chat, `${esc(short(p))}: hozir sotuvda emas (${esc(p.status)}).`); return true; }
    await send(chat, "👇 Shu xabarni mijozga yuboring (Forward). Mijoz tugmani bossa — o'zi band qiladi yoki BTS orqali buyurtma beradi, buyurtma tizimga tushadi.");
    await send(chat, `🛒 <b>${esc(short(p))}</b> — ${priceTxt(p)}\nBuyurtma berish uchun tugmani bosing: o'zingiz olib ketish (band qilish) yoki BTS orqali yetkazish, to'lov — shu botda.\n\nnoutgo_uz · ${PHONE}`,
      { reply_markup: { inline_keyboard: [[{ text: "🛒 Buyurtma berish", url: `https://t.me/noutgo_robot?start=${p.sku}` }]] } });
    return true;
  }
  if (cmd === "/stats") { await stats(chat); return true; }
  if (cmd === "/orders") { await adminOrders(chat); return true; }
  if (cmd === "/testers") {
    const { data } = await db.from("bot_testers").select("username,user_id,role").order("id");
    await send(chat, "👥 <b>Testerlar</b>\n" + (data ?? []).map((t: any) => `• ${t.username ? "@" + esc(t.username) : ""} ${t.user_id ?? "(hali /start bosmagan)"} — ${t.role}`).join("\n") + "\n\nQo'shish: /tester_add @username\nO'chirish: /tester_del @username"); return true;
  }
  if (cmd === "/tester_add" && arg) { const u = arg.replace(/^@/, "").trim(); await db.from("bot_testers").insert(/^\d+$/.test(u) ? { user_id: Number(u) } : { username: u }); await send(chat, `✅ ${esc(arg)} tester sifatida qo'shildi. U @noutgo_robot da /start bossin.`); return true; }
  if (cmd === "/tester_del" && arg) { const u = arg.replace(/^@/, "").trim(); if (/^\d+$/.test(u)) await db.from("bot_testers").delete().eq("user_id", Number(u)).neq("role", "admin"); else await db.from("bot_testers").delete().ilike("username", u).neq("role", "admin"); await send(chat, `🗑 ${esc(arg)} o'chirildi.`); return true; }
  if (cmd === "/card") {
    const m = arg.match(/^([\d\s]{16,23})\s*(.*)$/);
    if (!m) { await send(chat, `To'lov kartasi: ${esc(await setting("payment_card")) || "kiritilmagan"}\nO'rnatish: /card 8600123412341234 Ism Familiya`); return true; }
    const n = m[1].replace(/\D/g, "").replace(/(\d{4})(?=\d)/g, "$1 ");
    await setSetting("payment_card", n); await setSetting("payment_card_name", m[2].trim()); await send(chat, `✅ Karta saqlandi: ${esc(n)}${m[2] ? " — " + esc(m[2]) : ""}`); return true;
  }
  const setNum = async (field: string, label: string) => {
    const [sku, val] = arg.split(/\s+/); const p = sku ? await bySku(sku.toUpperCase()) : null;
    if (!p || !val) { await send(chat, `Foydalanish: ${cmd} SKU qiymat\nSKUlar: ${(await products()).map((x) => x.sku).join(", ")}`); return; }
    const v = Number(val);
    await db.from("products").update({ [field]: v, ...(field === "price_usd" ? { price: `$${v}` } : {}) }).eq("id", p.id); await send(chat, `✅ ${esc(p.sku)}: ${label} = ${esc(val)}`);
  };
  if (cmd === "/floor") { await setNum("floor_usd", "eng past narx"); return true; }
  if (cmd === "/price") { await setNum("price_usd", "narx"); return true; }
  if (cmd === "/battery") { await setNum("battery_pct", "batareya %"); return true; }
  const setSom = async (key: string, label: string) => { if (Number(arg) >= 1000) { await setSetting(key, String(Number(arg))); await send(chat, `✅ ${label}: ${som(Number(arg))} so'm`); } else await send(chat, `${label}: ${som(await num(key, 0))} so'm\nO'zgartirish: ${cmd} 150000`); };
  if (cmd === "/rate") { await setSom("usd_rate", "1$ kursi"); return true; }
  if (cmd === "/deposit") { await setSom("deposit_uzs", "Band qilish to'lovi"); return true; }
  if (cmd === "/ref_bonus") { await setSom("ref_friend_uzs", "Do'stga chegirma"); return true; }
  if (cmd === "/ref_reward") { await setSom("ref_reward_uzs", "Taklif qilganga mukofot"); return true; }
  if (cmd === "/app") { if (arg.startsWith("https://")) { await setSetting("miniapp_url", arg.trim()); await send(chat, "✅ Mini App manzili saqlandi."); } else await send(chat, `Mini App: ${esc(await appUrl()) || "hali ulanmagan"}`); return true; }
  if (cmd === "/admin") {
    await send(chat, "🛠 <b>Admin panel</b>\n\n/orders — buyurtmalar va holatini boshqarish\n/stats — kanal va bot statistikasi\n/testers, /tester_add @user, /tester_del @user\n/card 8600… Ism — to'lov kartasi\n/price SKU 270 · /floor SKU 250 · /battery SKU 89\n/rate 12000 · /deposit 300000\n/ref_bonus 100000 · /ref_reward 150000\n\n📦 <b>Trek yuborish:</b> BTS chekini rasmga olib, izohiga <code>N-1023 123456789</code> (buyurtma raqami va trek) yozib yuboring — mijozga avtomatik boradi.\n\nEski buyruqlar ishlaydi: /status /on /off /info /address /emergency /location",
      { reply_markup: { inline_keyboard: [[{ text: "📦 Buyurtmalar", callback_data: "a_orders" }, { text: "📊 Statistika", callback_data: "a_stats" }], [{ text: "👥 Testerlar", callback_data: "a_testers" }], ...(await appRow("📊 To'liq panel (ilova)", "#admin"))] } });
    return true;
  }
  return false;
}
// Admin sends a photo with caption "N-1023 TRACK" → tracking goes to the customer.
async function adminTrackPhoto(m: any): Promise<boolean> {
  const cap: string = m.caption ?? "", mt = cap.match(/N-?(\d{3,6})\s+([A-Za-z0-9-]{5,40})/i);
  if (!mt) return false;
  const { data: o } = await db.from("orders").select("*").eq("number", `N-${mt[1]}`).maybeSingle();
  if (!o) { await send(ADMIN, `#N-${mt[1]} topilmadi.`); return true; }
  if (o.delivery !== "bts") { await send(ADMIN, `#${o.number} — olib ketish buyurtmasi, trek kerak emas.`); return true; }
  const photo = m.photo ? m.photo[m.photo.length - 1].file_id : undefined;
  await sendTracking(o, mt[2], photo);
  await send(ADMIN, `✅ #${o.number}: trek ${esc(mt[2])} mijozga yuborildi, holat «yo'lda».`);
  return true;
}

// ------------------------------------------------------------------ noutgo.uz sign-in (see web-auth)
// The site shows a one-time link t.me/noutgo_robot?start=web_<code>. The customer confirms here; the browser that
// started the login (and only it) then receives a session. Phone codes are sent by web-auth; their ❌ button lands here too.
async function webLoginAsk(chat: number, code: string) {
  const { data: w } = await db.from("web_logins").select("id,status,expires_at,ua,place").eq("link_hash", await sha256hex(code)).eq("kind", "tg").maybeSingle();
  // Already approved and still valid: the browser just hasn't picked it up yet (e.g. the QR was scanned and the button not tapped).
  if (w && w.status === "approved" && Date.parse(w.expires_at) > Date.now()) return send(chat, "✅ Kirish allaqachon tasdiqlangan.\nBrauzerga qayting — sahifa bir necha soniyada ochiladi.");
  if (!w || w.status !== "pending" || Date.parse(w.expires_at) < Date.now()) return send(chat, "⌛ Bu kirish havolasi eskirgan yoki ishlatilgan.\nnoutgo.uz saytida «Telegram orqali kirish» tugmasini qayta bosing.");
  const ua = String(w.ua ?? "");
  const dev = (/Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /YaBrowser/.test(ua) ? "Yandex" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Brauzer") +
    (/Android/.test(ua) ? " · Android" : /iPhone|iPad/.test(ua) ? " · iOS" : /Windows/.test(ua) ? " · Windows" : /Mac OS X/.test(ua) ? " · macOS" : /Linux/.test(ua) ? " · Linux" : "");
  return send(chat, `🔐 <b>noutgo.uz saytiga kirish</b>\n\n💻 ${esc(dev)}${w.place ? "\n📍 " + esc(w.place) : ""}\n\nSaytda tugmani <b>hozir o'zingiz</b> bosgan bo'lsangiz — tasdiqlang. Sayt buyurtmalaringiz, keshbek va takliflaringizni ko'rsatadi.\nHavolani boshqa odam yuborgan bo'lsa — «Men emasman»ni bosing.`,
    { reply_markup: { inline_keyboard: [[{ text: "✅ Ha, kirish", callback_data: `wl:ok:${w.id}`, style: "success" }, { text: "❌ Men emasman", callback_data: `wl:no:${w.id}`, style: "danger" }]] } });
}
async function webLoginDecide(chat: number, mid: number | undefined, from: any, ok: boolean, id: string) {
  const edit = (text: string) => (mid ? tg("editMessageText", { chat_id: chat, message_id: mid, text, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } }) : send(chat, text));
  if (!/^[0-9a-f-]{36}$/.test(id)) return;
  const now = new Date().toISOString();
  if (!ok) {
    // A phone code can only be cancelled by the customer it was sent to.
    const { data } = await db.from("web_logins").update({ status: "denied", decided_at: now }).eq("id", id).eq("status", "pending").or(`kind.eq.tg,user_id.eq.${Number(from.id)}`).select("id");
    return edit(data?.length ? "❌ <b>Rad etildi.</b> Bu brauzer hisobingizga kira olmaydi." : "Bu so'rov allaqachon yopilgan.");
  }
  const { data } = await db.from("web_logins").update({ status: "approved", user_id: from.id, decided_at: now }).eq("id", id).eq("kind", "tg").eq("status", "pending").gt("expires_at", now).select("id");
  if (!data?.length) return edit("⌛ Bu kirish so'rovi eskirgan. Saytda qayta urinib ko'ring.");
  await edit("✅ <b>Kirish tasdiqlandi.</b> Brauzerga qayting — sahifa o'zi ochiladi.\nOchilmasa, saytdagi «Telegram orqali kirish» tugmasini bir marta bosing.");
  const { data: c } = await db.from("customers").select("phone_verified").eq("user_id", from.id).maybeSingle();
  if (!c?.phone_verified) await send(chat, "📱 Keyingi safar saytga <b>telefon raqam</b> bilan ham kirishingiz uchun raqamingizni ulang (bir marta):", { reply_markup: { keyboard: [[{ text: "📱 Raqamni ulash", request_contact: true }], [{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } });
}

// ------------------------------------------------------------------ private chat (testers)
async function onTesterMessage(m: any, t: Tester) {
  const chat = m.chat.id, from = m.from, text: string = m.text ?? "";
  const [cmd0] = text.split(/\s+/); const cmd = cmd0.split("@")[0]; const arg = text.slice(cmd0.length).trim();
  const { isNew } = await customer(from);
  const s = await session(from.id);
  if (text === "❌ Bekor qilish") { s.step = null; s.cart = null; await setSession(from.id, s); return send(chat, "Bekor qilindi.", { reply_markup: mainKb(t.role === "admin") }); }
  // Admin answers a customer question (copied to the customer as the bot).
  if (t.role === "admin" && s.step?.t === "reply" && !text.startsWith("/") && !MENU.includes(text)) {
    const to = s.step.to, qmsg = s.step.msg; s.step = null; await setSession(from.id, s);
    await send(to, "💬 <b>noutgo admin javobi:</b>", qmsg ? { reply_parameters: { message_id: qmsg, allow_sending_without_reply: true } } : {});
    const r = await tg("copyMessage", { chat_id: to, from_chat_id: chat, message_id: m.message_id });
    if (r.ok && qmsg) react(to, qmsg, "❤");
    return send(chat, r.ok ? "✅ Javob mijozga yuborildi." : "⚠️ Yuborilmadi: " + esc(r.description));
  }
  if (t.role === "admin" && s.step?.t === "counter" && /^\d{1,5}\s*\$?$/.test(text.trim())) { const id = s.step.off; s.step = null; await setSession(from.id, s); return sendCounter(chat, id, parseInt(text, 10)); }
  if (t.role === "admin" && s.step?.t === "cb_amt" && /^\d{1,5}([.,]\d{1,2})?\s*\$?$/.test(text.trim())) return cbApply(chat, from.id, Number(text.replace(",", ".").replace("$", "")), !!s.step.laptop, null);
  if (t.role === "admin" && s.step?.t === "cb_claim" && /^\d{2,4}\s*\$?$/.test(text.trim())) {
    const cid = s.step.id; s.step = null; await setSession(from.id, s);
    const r = await db.rpc("cb_claim_decide", { cid, approve: true, price: parseInt(text, 10), admin: from.id });
    if (r.error) return send(chat, "⚠️ " + cbMsg(r.error));
    const { data: c } = await db.from("cb_claims").select("user_id,laptop").eq("id", cid).maybeSingle();
    if (c) await send(c.user_id, `🎉 Xaridingiz tasdiqlandi: <b>${esc(c.laptop)}</b>\nSizga <b>${usd(r.data)}$ keshbek</b> tushdi! Keyingi xaridda ishlatishingiz yoki yaqinlaringizga sovg'a qilishingiz mumkin.`);
    return send(chat, `✅ So'rov #${cid} tasdiqlandi: ${usd(r.data)}$ keshbek berildi.`);
  }
  // Phone shared from the Mini App ("Telegram raqamimni olish") — save it quietly.
  if (m.contact && s.step?.t !== "phone") {
    if (m.contact.user_id === from.id) { await db.from("customers").update({ phone_verified: true, phone: String(m.contact.phone_number).startsWith("+") ? m.contact.phone_number : "+" + m.contact.phone_number }).eq("user_id", from.id); return send(chat, "✅ Raqamingiz saqlandi. Endi noutgo.uz saytiga raqam bilan ham kira olasiz.", { reply_markup: mainKb(t.role === "admin") }); }
    return send(chat, "Iltimos, o'zingizning raqamingizni yuboring.");
  }
  // Customer question for the main admin.
  if (s.step?.t === "ask" && !text.startsWith("/") && !MENU.includes(text)) {
    s.step = null; await setSession(from.id, s);
    const c = (await db.from("customers").select("phone").eq("user_id", from.id).maybeSingle()).data;
    react(chat, m.message_id, "👌");
    await send(ADMIN, `📩 <b>Mijozdan savol</b>\n${who(from)} · ID ${from.id}${c?.phone ? " · " + esc(c.phone) : ""}`, { reply_markup: { inline_keyboard: [[{ text: "↩️ Javob berish", callback_data: `arp:${from.id}:${m.message_id}`, style: "primary" }]] } });
    await tg("copyMessage", { chat_id: ADMIN, from_chat_id: chat, message_id: m.message_id });
    return send(chat, "✅ <b>Xabaringiz asosiy adminga yuborildi.</b>\nJavob shu chatga keladi — odatda bir necha daqiqada.", { reply_markup: mainKb(t.role === "admin") });
  }
  if (t.role === "admin" && m.photo && s.step?.t === "track") {
    const o = (await db.from("orders").select("*").eq("id", s.step.order).maybeSingle()).data;
    const tr = (m.caption ?? "").trim();
    if (!tr) return send(chat, "Rasm izohiga trek raqamini yozib, qayta yuboring.");
    s.step = null; await setSession(from.id, s);
    if (o) { await sendTracking(o, tr, m.photo[m.photo.length - 1].file_id); return send(chat, `✅ #${o.number}: trek mijozga yuborildi, holat «yo'lda».`); }
  }
  if (t.role === "admin" && m.photo && (await adminTrackPhoto(m))) return;
  // steps
  if ((s.step?.t === "name" || s.step?.t === "phone") && !s.cart) { s.step = null; await setSession(from.id, s); }
  if (s.step?.t === "name" && text && !text.startsWith("/")) { s.cart.name = text.replace(/^👤\s*/, "").slice(0, 60); await setSession(from.id, s); return askPhone(chat, from); }
  if (s.step?.t === "phone" && (m.contact || /^\+?\d{9,13}$/.test(text.replace(/[\s()-]/g, "")))) {
    s.cart.phone = m.contact ? (String(m.contact.phone_number).startsWith("+") ? m.contact.phone_number : "+" + m.contact.phone_number) : text.replace(/[()]/g, "").replace(/\s+/g, " ").trim();
    await setSession(from.id, s); await db.from("customers").update({ phone: s.cart.phone, ...(m.contact?.user_id === from.id ? { phone_verified: true } : {}) }).eq("user_id", from.id);
    return createOrder(chat, from, t);
  }
  if (s.step?.t === "phone" && text && !text.startsWith("/") && text !== "❌ Bekor qilish" && !MENU.includes(text)) return send(chat, "Raqamni to'liq yozing, masalan: +998 90 123 45 67 — yoki «📱 Raqamni yuborish» tugmasini bosing.");
  if (s.step?.t === "offer" && /^\d{2,4}\s*\$?$/.test(text.trim())) return bid(chat, from, s.step.sku, parseInt(text, 10));
  if (s.step?.t === "receipt" && (m.photo || m.document)) { react(chat, m.message_id, "👀"); return onReceipt(chat, from, m, s.step.order); }
  if (s.step?.t === "feedback" && text && !text.startsWith("/")) {
    await db.from("feedback").update({ text: text.slice(0, 1500) }).eq("id", s.step.id);
    s.step = null; await setSession(from.id, s);
    await send(ADMIN, `💬 <b>Mijoz fikri</b> (${who(from)}):\n«${esc(text.slice(0, 800))}»`);
    return send(chat, "Rahmat! Fikringiz biz uchun juda muhim 🙏", { reply_markup: mainKb(t.role === "admin") });
  }
  if (cmd === "/start") {
    await log("bot", "start", from.id, null, { param: arg });
    syncCommands(chat, t.role).catch(() => {});
    if (arg.startsWith("web_")) return webLoginAsk(chat, arg.slice(4));
    if (arg.startsWith("cb_")) return t.role === "admin" ? cbScan(chat, from.id, arg.slice(3)) : send(chat, "🔐 Bu keshbek kodi — uni faqat noutgo admini skanerlaydi. Kodni adminga ko'rsating.");
    if (arg.startsWith("gift_")) {
      const g = await db.rpc("cb_gift_claim", { chash: await sha256hex(arg.slice(5)), uid: from.id }).single();
      if (g.error) return send(chat, "⚠️ " + cbMsg(g.error));
      const gd: any = g.data;
      await send(gd.from_user, `🎁 Siz yuborgan <b>${usd(gd.amount_c)}$</b> keshbekni ${esc(from.first_name)} oldi.`);
      await sticker(chat, "🎉");
      return send(chat, `🎁 <b>Sizga ${usd(gd.amount_c)}$ keshbek sovg'a qilindi!</b>\nUni noutgo'dan xarid qilganda ishlatasiz.`, { reply_markup: { inline_keyboard: [...(await appRow("💰 Keshbekni ko'rish", "#cb"))] } });
    }
    if (arg.startsWith("ref_")) await applyReferral(from, arg.slice(4), isNew);
    if (isNew) await send(chat, `🎁 <b>Sizga 7$ bonus berildi!</b> Birinchi noutbuk xaridingizda ishlatasiz (${await num("cb_welcome_days", 90)} kun amal qiladi).`);
    await send(chat, `<b>Assalomu alaykum, ${esc(from.first_name)}!</b>\nMen noutgo_uz yordamchi botiman 🤖 Shu yerda noutbuk tanlab, band qilishingiz yoki BTS orqali buyurtma berishingiz mumkin.\nnoutgo_uz — tekshirilgan b/u noutbuklar. Original zaryadka · 2 hafta kafolat · butun O'zbekiston bo'ylab.${(await live()) ? "" : "\n\n<i>Test rejimi — faqat testerlar ko'radi.</i>"}`, { reply_markup: mainKb(t.role === "admin") });
    if (/^m\d{1,7}$/.test(arg)) {
      // The website sends the product's own channel message id; one post can hold several products (e.g. two chargers).
      const { data: here } = await db.from("products").select("sku,short_name,model,price_usd").eq("status", "available").eq("channel_msg_id", Number(arg.slice(1))).limit(10);
      if (here?.length === 1) return showCard(chat, from.id, here[0].sku);
      if (here && here.length > 1) return send(chat, "Bu e'londa bir nechta mahsulot bor — qaysi biri kerak?", { reply_markup: { inline_keyboard: here.map((x: any) => [{ text: `${short(x)}${x.price_usd ? " — " + x.price_usd + "$" : ""}`, callback_data: `card:${x.sku}:0` }]) } });
      await send(chat, "Bu e'lon botda topilmadi — sotilgan bo'lishi mumkin. Sotuvdagilarni ko'ring yoki @noutgo ga yozing.");
      return showCatalog(chat);
    }
    const sku = arg.split("_")[0].toUpperCase();
    if (sku && arg !== "catalog" && !arg.startsWith("ref_") && (await bySku(sku))) return showCard(chat, from.id, sku);
    return showCatalog(chat);
  }
  if (t.role === "admin" && cmd.startsWith("/") && (await adminCommand(chat, cmd, arg))) return;
  if (cmd === "/katalog") return showCatalog(chat);
  if (cmd === "/byudjet") return budget(chat);
  if (cmd === "/solishtirish") return compareMenu(chat, "");
  if (cmd === "/buyurtmalar") return myOrders(chat, from.id);
  if (cmd === "/taklif") return referral(chat, from);
  if (cmd === "/keshbek" || text === "💰 Keshbek") {
    const { data: b } = await db.rpc("cb_balance", { uid: from.id }).single();
    const bb: any = b ?? { main_c: 0, welcome_c: 0 };
    return send(chat, `💰 <b>Keshbek balansingiz</b>\nKeshbek: <b>${usd(bb.main_c)}$</b>\n🎁 Bonus: <b>${usd(bb.welcome_c)}$</b> (faqat noutbukka)\n\nHar bir noutbukdan ${await num("cb_rate_pct", 2)}% keshbek. Ishlatish, sovg'a qilish va oldingi xaridni qo'shish — ilovada.`, { reply_markup: { inline_keyboard: await appRow("💰 Keshbek bo'limi", "#cb") } });
  }
  if (cmd === "/dokon") { const row = await appRow("💻 Katalogni ochish"); return send(chat, row.length ? "💻 noutgo_uz ilovasi — barcha noutbuklar, solishtirish va buyurtma.\n🌐 Sayt: noutgo.uz · 📷 instagram.com/noutgo.uz" : "Ilova hozircha mavjud emas.", row.length ? { reply_markup: { inline_keyboard: row } } : {}); }
  if (cmd === "/savol") { s.step = { t: "ask" }; await setSession(from.id, s); return send(chat, `✍️ <b>Savolingizni yozing</b> — matn, rasm yoki ovozli xabar.\nUni asosiy adminga yetkazaman.\n\n📞 Shoshilinch bo'lsa: ${PHONE}`, { reply_markup: { keyboard: [[{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } }); }
  if (cmd === "/yordam") return send(chat, `ℹ️ <b>noutgo_uz bot — yordam</b>\n\n/katalog — sotuvdagi noutbuklar\n/buyurtmalar — buyurtmalarim\n/keshbek — bonus balansi\n\nSavol bo'lsa shu yerga yozing yoki: 📞 ${PHONE} · @noutgo\nℹ️ <a href="${INFO_POST}">To'lov va yetkazish tartibi</a>\n🌐 <a href="https://noutgo.uz">noutgo.uz</a> · 📷 <a href="${INSTAGRAM}">Instagram</a>`, { link_preview_options: { is_disabled: true } });
  if (text === "💻 Katalog") return showCatalog(chat);
  if (text === "🔎 Byudjet bo'yicha") return budget(chat);
  if (text === "📦 Buyurtmalarim") return myOrders(chat, from.id);
  if (text === "🎁 Do'stni taklif qilish") return referral(chat, from);
  if (text === "💬 Admin bilan bog'lanish") { s.step = { t: "ask" }; await setSession(from.id, s); return send(chat, `✍️ <b>Savolingizni yozing</b> — matn, rasm yoki ovozli xabar.\nUni asosiy adminga yetkazaman.\n\n📞 Shoshilinch bo'lsa: ${PHONE}`, { reply_markup: { keyboard: [[{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } }); }
  if (text === "🛠 Admin panel" && t.role === "admin") return adminCommand(chat, "/admin", "");
  if (text.startsWith("🛍")) return send(chat, "🛍 Ilovani shu tugma orqali oching:", { reply_markup: { inline_keyboard: await appRow() } }).then(() => send(chat, "Menyu yangilandi.", { reply_markup: mainKb(t.role === "admin") }));
  if (m.photo || m.document) return send(chat, "Chek yuborish uchun avval buyurtmadagi «✅ To'ladim» tugmasini bosing.");
  if (t.role !== "admin") return forward({ update_id: 0, message: m }); // free questions → the live AI
  return send(chat, "Buyruqlar: /admin · Mijoz sifatida sinash uchun tugmalardan foydalaning.");
}

// ------------------------------------------------------------------ callbacks
async function onCallback(q: any) {
  const from = q.from, chat = q.message?.chat?.id ?? from.id, mid = q.message?.message_id, d: string = q.data ?? "";
  const t = await tester(from);
  const ack = (text?: string, alert = false) => tg("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text, show_alert: alert } : {}) });
  if (!t) return ack("Tez orada ishga tushadi 🙂", true);
  const [k, a, b, c] = d.split(":");
  await ack();
  const isAdmin = t.role === "admin";
  if (q.message?.chat?.type && q.message.chat.type !== "private" && !isAdmin) return; // in groups only the owner can press bot buttons
  const clearKb = () => (mid ? tg("editMessageReplyMarkup", { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: [] } }) : null);
  if (k === "wl") return webLoginDecide(chat, mid, from, a === "ok", d.slice(6));
  switch (k) {
    case "cbc": { // admin decides a past-purchase claim
      if (!isAdmin) return;
      const cid = Number(b);
      if (a === "no") { const r = await db.rpc("cb_claim_decide", { cid, approve: false, price: null, admin: from.id }); await clearKb(); if (r.error) return send(chat, "⚠️ " + cbMsg(r.error)); const { data: c } = await db.from("cb_claims").select("user_id,laptop").eq("id", cid).maybeSingle(); if (c) await send(c.user_id, `ℹ️ «${esc(c.laptop)}» xaridi bo'yicha so'rovingiz tasdiqlanmadi. Savol bo'lsa: @noutgo`); return send(chat, `❌ So'rov #${cid} rad etildi.`); }
      const s = await session(from.id); s.step = { t: "cb_claim", id: cid }; await setSession(from.id, s); await clearKb();
      return send(chat, `✍️ So'rov #${cid}: noutbuk necha dollarga sotilgan edi? Faqat raqam yozing (masalan <code>350</code>).`);
    }
    case "cbr": { // admin applies a scanned spend code
      if (!isAdmin) return;
      const s = await session(from.id);
      if (a === "cancel") { s.step = null; await setSession(from.id, s); await clearKb(); return send(chat, "Bekor qilindi. Kod ishlatilmadi."); }
      if (s.step?.t !== "cb" && s.step?.t !== "cb_amt") return send(chat, "Avval mijozning QR kodini oching.");
      if (a === "o") { const { data: o } = await db.from("orders").select("id,price_usd,total_uzs,rate,products(category)").eq("id", Number(b)).maybeSingle(); if (!o) return; await clearKb(); return cbApply(chat, from.id, Number(o.price_usd), (o as any).products?.category === "laptop", o.id); }
      if (a === "x") { s.step = { ...s.step, t: "cb_amt", laptop: b === "l" }; await setSession(from.id, s); await clearKb(); return send(chat, `✍️ ${b === "l" ? "Noutbuk" : "Aksessuar"} xaridi summasini dollarda yozing (masalan <code>350</code>).`); }
      return;
    }
    case "cat": return showCatalog(chat);
    case "myo": return myOrders(chat, from.id);
    case "budget": return budget(chat);
    case "bud": { const lo = Number(a), hi = Number(b); const list = (await products("laptop")).filter((p) => p.price_usd && p.price_usd >= lo && p.price_usd < hi); return showCatalog(chat, list, hi > 9000 ? (lo ? `💰 ${lo}$ dan yuqori` : "💻 Barcha noutbuklar") : `💰 ${lo}–${hi}$`); }
    case "notify": await log("bot", "notify_request", from.id); return send(chat, "✅ Yaxshi! Mos noutbuk kelishi bilan sizga yozamiz.");
    case "card": return showCard(chat, from.id, a, Number(b || 0), c === "e" ? mid : undefined);
    case "alb": { const p = await bySku(a); if (!p?.photo_ids?.length) return; return tg("sendMediaGroup", { chat_id: chat, media: p.photo_ids.slice(0, 10).map((id: string) => ({ type: "photo", media: id })) }); }
    case "vid": { const p = await bySku(a); if (p?.video_id) return tg("sendVideo", { chat_id: chat, video: p.video_id, caption: `🎥 ${short(p)} — holat videosi`, reply_markup: { inline_keyboard: [[{ text: "⬅️ Kartaga qaytish", callback_data: `card:${a}:0` }]] } }); return; }
    case "spec": return showSpec(chat, a);
    case "cmp": return compareMenu(chat, a ?? "");
    case "cmpw": return compare(chat, a, b);
    case "off": return askOffer(chat, from.id, a);
    case "bid": return bid(chat, from, a, Number(b));
    case "acc": {
      const s = await session(from.id);
      if (!s.counters || s.counters[a] !== Number(b)) return send(chat, "Bu taklif eskirgan. Narxni qaytadan taklif qiling 🙏", { reply_markup: { inline_keyboard: [[{ text: "💬 Narx taklif qilish", callback_data: `off:${a}` }]] } });
      s.deals = s.deals ?? {}; s.deals[a] = Number(b); delete s.counters[a]; await setSession(from.id, s);
      { const pp = await bySku(a); await send(ADMIN, `🤝 <b>Taklif qabul qilindi</b>: ${who(from)} — ${esc(pp?.model ?? a)} — <b>${b}$</b>. Narx 2 soat saqlanadi.`); }
      return send(chat, `🤝 Kelishdik — ${b}$! Narx 2 soat saqlanadi.`, { reply_markup: { inline_keyboard: [[{ text: "🛒 Buyurtma berish", callback_data: `ord:${a}`, style: "success" }]] } }); }
    case "ord": return startOrder(chat, from, a);
    case "dl": {
      const s = await session(from.id); if (!s.cart) return send(chat, "Avval mahsulotni tanlang.", { reply_markup: { inline_keyboard: [[{ text: "💻 Katalog", callback_data: "cat" }]] } });
      s.cart.delivery = a; s.cart.office = null; s.cart.pay = null; await setSession(from.id, s);
      if (a === "p") { await pickupInfo(chat); return askPayMode(chat); }
      return askRegion(chat);
    }
    case "pm": { const s = await session(from.id); if (!s.cart) return; s.cart.pay = a; await setSession(from.id, s); return askName(chat, from); }
    case "rg": { const s = await session(from.id); if (!s.cart) return; s.cart.region = REGIONS[Number(a)]; await setSession(from.id, s); return askCity(chat, Number(a)); }
    case "ct": return askOffice(chat, Number(a), Number(b));
    case "of": {
      const s = await session(from.id); if (!s.cart) return;
      const { data: o } = await db.from("bts_offices").select("*").eq("code", a).maybeSingle(); if (!o) return;
      s.cart.office = o.code; s.cart.region = o.region; await setSession(from.id, s);
      await send(chat, `🏢 <b>BTS filiali:</b> ${esc(o.name)} (${esc(o.code)})\n📍 ${esc(o.city)}, ${esc(o.address)}\n🕒 ${esc(o.hours)}\n🚚 Yetkazish: taxminan ${String(o.region).startsWith("Toshkent") ? "30 000" : "45 000"} so'm, 1–3 kun.`);
      return askPayMode(chat, true);
    }
    case "paid": {
      const { data: o } = await db.from("orders").select("id,user_id,state,total_uzs,paid_uzs,pay_mode,updated_at").eq("id", Number(a)).maybeSingle();
      const bal = o && Number(o.paid_uzs) > 0 && due(o) > 0 && ["paid", "reserved", "ready", "shipped", "delivered"].includes(o.state);
      if (!o || o.user_id !== from.id || !(["await_pay", "rejected"].includes(o.state) || bal || latePayable(o))) return send(chat, "Bu buyurtma uchun chek kutilmayapti.");
      const s = await session(from.id); s.step = { t: "receipt", order: o.id }; await setSession(from.id, s); return send(chat, bal ? `📎 Qolgan <b>${som(due(o))} so'm</b> to'lov chekini (skrinshot yoki PDF) shu yerga yuboring.` : "📎 To'lov chekini (skrinshot yoki PDF) shu yerga yuboring.");
    }
    case "can": {
      const { data: o } = await db.from("orders").select("id,state,number,user_id,paid_uzs").eq("id", Number(a)).maybeSingle();
      if (!o || o.user_id !== from.id || !["await_pay", "rejected", "reserved"].includes(o.state) || Number(o.paid_uzs ?? 0) > 0) return send(chat, "Bu buyurtmani bekor qilib bo'lmaydi. Admin bilan bog'laning: @noutgo");
      await db.from("orders").update({ state: "cancelled", updated_at: new Date().toISOString() }).eq("id", o.id);
      await clearKb(); await send(ADMIN, `❌ #${o.number} mijoz tomonidan bekor qilindi.`);
      return send(chat, "Buyurtma bekor qilindi.");
    }
    case "rcv": {
      const { data: o } = await db.from("orders").select("*").eq("id", Number(a)).maybeSingle();
      if (!o || o.user_id !== from.id || !["shipped", "delivered", "ready"].includes(o.state)) return;
      await clearKb(); await setState(o, "received", { received_at: new Date().toISOString() });
      const { data: rf } = await db.from("referrals").select("id,referrer_id").eq("friend_id", from.id).eq("state", "joined").maybeSingle();
      if (rf) {
        const reward = await num("ref_reward_uzs", 150000);
        await db.from("referrals").update({ state: "bought", order_id: o.id, reward_uzs: reward }).eq("id", rf.id);
        await send(rf.referrer_id, `🎉 Siz taklif qilgan do'stingiz ${who(from)} noutbuk sotib oldi! 14 kun o'tgach, qaytarilmasa, sizga <b>${som(reward)} so'm</b> o'tkaziladi.`);
        await send(ADMIN, `👥 Taklif bo'yicha xarid: ${who(from)} (#${o.number}) ← ID ${rf.referrer_id}. 14 kundan so'ng ${som(reward)} so'm mukofot to'lanadi.`);
      }
      await send(ADMIN, `🎉 #${o.number}: mijoz qabul qilganini tasdiqladi.${due(o) ? ` ⚠️ Qolgan to'lov: ${som(due(o))} so'm` : ""}`);
      const earned = (await db.rpc("cb_award_order", { oid: o.id })).data ?? 0;
      if (earned > 0) await send(chat, `💰 Sizga <b>${usd(earned)}$ keshbek</b> tushdi! Keyingi xaridda ishlatishingiz yoki yaqinlaringizga sovg'a qilishingiz mumkin.`);
      await sticker(chat, "🎉");
      if (due(o)) await send(chat, `💳 Eslatma: qolgan <b>${som(due(o))} so'm</b> to'lovni kartaga o'tkazib, chekini yuboring.`, { reply_markup: { inline_keyboard: [[{ text: "📎 Chekni yuborish", callback_data: `paid:${o.id}`, style: "primary" }]] } });
      return send(chat, `<b>Xaridingiz bilan tabriklaymiz!</b>\n🛡 Kafolat bugundan 2 hafta — tugashidan oldin eslatamiz.\n\nnoutgo'ni qanday baholaysiz?`, { message_effect_id: FX.party, reply_markup: { inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: `${n} ⭐`, callback_data: `rt:${o.id}:${n}` }))] } });
    }
    case "rt": {
      const n = Math.max(1, Math.min(5, Number(b)));
      const { data: o } = await db.from("orders").select("id,user_id,number").eq("id", Number(a)).maybeSingle();
      if (!o || o.user_id !== from.id) return;
      await clearKb();
      const { data: f } = await db.from("feedback").insert({ order_id: o.id, user_id: from.id, rating: n }).select("id").single();
      await log("bot", "feedback", from.id, null, { order: o.id, rating: n });
      const s = await session(from.id); s.step = { t: "feedback", id: f!.id }; await setSession(from.id, s);
      await send(ADMIN, `⭐ Baho: <b>${n}/5</b> — ${who(from)} (#${o.number})`);
      return send(chat, `${"⭐".repeat(n)} Rahmat! Fikringizni bir-ikki gap bilan yozib qoldirasizmi? (noutbuk, xizmat, yetkazish haqida)`, { reply_markup: { keyboard: [[{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } });
    }
    case "ref": return referral(chat, from);
    case "shp": { // test-only shipping simulation
      const { data: o } = await db.from("orders").select("*").eq("id", Number(a)).maybeSingle();
      if (o && o.is_test && (o.user_id === from.id || isAdmin)) { await clearKb(); if (o.delivery === "pickup") return handOver(o); return sendTracking(o, "TEST" + (100000 + o.id)); }
      return;
    }
  }
  // ---- admin only below
  if (!isAdmin) return;
  if (k === "a_orders") return adminOrders(chat);
  if (k === "a_stats") return stats(chat);
  if (k === "a_testers") return adminCommand(chat, "/testers", "");
  if (k === "aord") return adminOrderCard(chat, Number(a));
  if (k === "arp") { const s = await session(from.id); s.step = { t: "reply", to: Number(a), msg: Number(b) || null }; await setSession(from.id, s); return send(chat, `↩️ Javobingizni yozing (matn, rasm yoki ovoz) — mijozga bot nomidan yuboriladi.`, { reply_markup: { keyboard: [[{ text: "❌ Bekor qilish" }]], resize_keyboard: true, one_time_keyboard: true } }); }
  if (k === "aco") {
    const { data: off } = await db.from("offers").select("*,products(sku,model,price_usd)").eq("id", Number(a)).maybeSingle(); if (!off) return;
    await clearKb();
    const st = await session(from.id); st.step = { t: "counter", off: off.id }; await setSession(from.id, st);
    const m1 = midPrice(off.amount_usd, off.products.price_usd);
    return send(chat, `↔️ <b>Qarshi taklif</b> — ${esc(off.products.model)}
Mijoz: ${off.amount_usd}$ · ro'yxatda: ${off.products.price_usd}$
Narxni yozing (masalan <code>${m1}</code>) yoki tugmani bosing:`, { reply_markup: { inline_keyboard: [[{ text: `↔️ ${m1}$`, callback_data: `acs:${off.id}:${m1}` }, { text: `✅ ${off.amount_usd}$ qabul`, callback_data: `aok:${off.id}:${off.amount_usd}`, style: "success" }], [{ text: "❌ Rad etish", callback_data: `ano:${off.id}`, style: "danger" }]] } });
  }
  if (k === "acs") { await clearKb(); const st = await session(from.id); if (st.step?.t === "counter") { st.step = null; await setSession(from.id, st); } return sendCounter(chat, Number(a), Number(b)); }
  if (k === "aok" || k === "ano") {
    const { data: off } = await db.from("offers").select("*,products(sku,model)").eq("id", Number(a)).maybeSingle(); if (!off) return;
    await clearKb();
    { const st = await session(from.id); if (st.step?.t === "counter") { st.step = null; await setSession(from.id, st); } }
    if (k === "ano") { await db.from("offers").update({ decision: "declined", decided_by: "admin" }).eq("id", off.id); await send(chat, "Rad javobi yuborildi."); return send(off.user_id, "Afsuski, bu narxda bera olmaymiz 🙏 Arzonroq variantlarni ko'rasizmi?", { reply_markup: { inline_keyboard: [[{ text: "💻 Arzonroq variantlar", callback_data: "bud:0:300" }]] } }); }
    const v = Number(b); await db.from("offers").update({ decision: "accepted", decided_by: "admin", final_usd: v }).eq("id", off.id);
    const s = await session(off.user_id); s.deals = s.deals ?? {}; s.deals[off.products.sku] = v; await setSession(off.user_id, s);
    await send(chat, `Javob yuborildi: ${v}$`);
    return send(off.user_id, `✅ Admin javobi: <b>${esc(off.products.model)}</b> siz uchun <b>${v}$</b>.`, { reply_markup: { inline_keyboard: [[{ text: "🛒 Buyurtma berish", callback_data: `ord:${off.products.sku}`, style: "success" }]] } });
  }
  const { data: o } = await db.from("orders").select("*").eq("id", Number(a)).maybeSingle();
  if (!o) return;
  if ((k === "pok" || k === "pno") && o.state !== "checking") {
    const { data: pend } = await db.from("payments").select("id").eq("order_id", o.id).eq("state", "pending").limit(1);
    if (!pend?.length || due(o) <= 0) return send(chat, `#${o.number} holati: ${ST[o.state] ?? o.state}${due(o) ? "" : " · to'liq to'langan"}`);
    await clearKb();
    if (k === "pok") { await confirmBalance(o, from.id); return send(chat, `✅ #${o.number}: qolgan to'lov tasdiqlandi — to'liq to'langan.`); }
    await db.from("payments").update({ state: "rejected", confirmed_by: from.id, decided_at: new Date().toISOString() }).eq("order_id", o.id).eq("state", "pending");
    await send(chat, `❌ #${o.number}: qolgan to'lov rad etildi.`);
    return send(o.user_id, `⚠️ #${o.number}: qolgan to'lov topilmadi. Chekni tekshirib qayta yuboring yoki @noutgo ga yozing.`, { reply_markup: { inline_keyboard: [[{ text: "📎 Chekni qayta yuborish", callback_data: `paid:${o.id}` }]] } });
  }
  if (k === "pok" || k === "pno") {
    await clearKb();
    if (k === "pok") { await confirmPayment(o, from.id); return send(chat, `✅ #${o.number} tasdiqlandi.${o.is_test ? "\n🧪 Test: haqiqiy mahsulot va kanal o'zgarmadi." : ""}`, { reply_markup: { inline_keyboard: [[{ text: "📋 Buyurtmani boshqarish", callback_data: `aord:${o.id}` }], ...(o.is_test ? [[{ text: "⏩ Keyingi bosqich (test)", callback_data: `shp:${o.id}` }]] : [])] } }); }
    // The customer gets 2 hours to send the right receipt; then the order expires and the laptop is free again.
    await setState(o, "rejected", { reserved_until: new Date(Date.now() + 2 * 3600_000).toISOString() });
    await db.from("payments").update({ state: "rejected", confirmed_by: from.id, decided_at: new Date().toISOString() }).eq("order_id", o.id).eq("state", "pending");
    await send(chat, `❌ #${o.number} rad etildi.`);
    return send(o.user_id, `⚠️ #${o.number}: to'lov topilmadi. Iltimos, chekni tekshirib qayta yuboring yoki admin bilan bog'laning: @noutgo`, { reply_markup: { inline_keyboard: [[{ text: "📎 Chekni qayta yuborish", callback_data: `paid:${o.id}` }]] } });
  }
  // An old order card can be tapped after the order moved on (second tap, scrolled-up message): run an action only from
  // the states adminOrderCard offers it in, so a stale "Topshirildi" can't mark a cancelled laptop sold.
  const OK_FROM: Record<string, (o: any) => boolean> = {
    atr: (o) => o.delivery === "bts" && o.state === "paid",
    aho: (o) => o.delivery === "pickup" && ["ready", "reserved"].includes(o.state),
    adl: (o) => o.state === "shipped",
    acn: (o) => ["await_pay", "reserved", "checking", "rejected"].includes(o.state),
  };
  if (OK_FROM[k] && !OK_FROM[k](o)) {
    await clearKb();
    return send(chat, `#${o.number} holati endi: ${ST[o.state] ?? o.state} — bu tugma eskirgan.`, { reply_markup: { inline_keyboard: [[{ text: "📋 Buyurtmani boshqarish", callback_data: `aord:${o.id}` }]] } });
  }
  if (k === "atr") { const s = await session(from.id); s.step = { t: "track", order: o.id }; await setSession(from.id, s); return send(chat, `📦 #${o.number}: BTS chekining rasmini yuboring, izohiga trek raqamini yozing.`); }
  if (k === "aho") { await clearKb(); if (!o.is_test) await markSold(o.product_id, "sold"); await handOver(o); return send(chat, `🤝 #${o.number} topshirildi deb belgilandi.`); }
  if (k === "adl") { await clearKb(); await setState(o, "delivered"); await send(o.user_id, `📬 #${o.number}: buyurtmangiz yetkazildi. Iltimos, qabul qilganingizni tasdiqlang:`, { reply_markup: { inline_keyboard: [[{ text: "✅ Qabul qildim", callback_data: `rcv:${o.id}`, style: "success" }]] } }); return send(chat, "Belgilandi."); }
  if (k === "acn") { await clearKb(); await setState(o, "cancelled"); if (!o.is_test) await db.from("products").update({ status: "available" }).eq("id", o.product_id).eq("status", "reserved"); await send(o.user_id, `❌ #${o.number} buyurtmangiz bekor qilindi. Savollar bo'lsa: @noutgo`); return send(chat, `#${o.number} bekor qilindi.`); }
}

// ------------------------------------------------------------------ inline: referral invite card
async function onInline(q: any) {
  const t = await tester(q.from);
  if (!t) return tg("answerInlineQuery", { inline_query_id: q.id, results: [], cache_time: 30, is_personal: true });
  await customer(q.from);
  const code = await refCode(q.from), bonus = await num("ref_friend_uzs", 100000);
  const link = `https://t.me/noutgo_robot?start=ref_${code}`;
  const caption = `🎁 <b>${esc(q.from.first_name)} sizga noutgo'dan ${som(bonus)} so'm chegirma sovg'a qildi!</b>\n\nTekshirilgan premium noutbuklar · original zaryadka · 2 hafta kafolat · BTS orqali butun O'zbekiston bo'ylab.\n\nChegirma birinchi noutbukingizga avtomatik qo'llanadi 👇`;
  const markup = { inline_keyboard: [[{ text: `🎁 ${som(bonus)} so'm chegirmani olish`, url: link }]] };
  const card = `${SUPA}/functions/v1/shop-api?a=refcard&v=2`;
  return tg("answerInlineQuery", { inline_query_id: q.id, cache_time: 0, is_personal: true, results: [
    { type: "photo", id: "ref_card", photo_url: card, thumbnail_url: card, photo_width: 960, photo_height: 540, title: "Taklifnoma", description: `Do'stingizga ${som(bonus)} so'm chegirma`, caption, parse_mode: "HTML", reply_markup: markup },
  ] });
}

// ------------------------------------------------------------------ channel & group
async function onChannelPost(p: any) {
  if (p.chat?.id !== CHANNEL) return;
  if (p.new_chat_photo || p.delete_chat_photo || p.pinned_message) {
    if (p.new_chat_photo || p.delete_chat_photo) {
      const r = await tg("deleteMessage", { chat_id: CHANNEL, message_id: p.message_id });
      if (r.ok) await setSetting("logo_notice_deleted", JSON.stringify({ id: p.message_id, at: Date.now() }));
    }
    await setSetting("channel_last_id", String(p.message_id));
    return;
  }
  await setSetting("channel_last_id", String(p.message_id));
  await db.from("channel_posts").upsert({ message_id: p.message_id, chat_id: CHANNEL, kind: p.photo ? "photo" : p.video ? "video" : "text", text: (p.caption ?? p.text ?? "").slice(0, 2000), has_photo: !!p.photo, posted_at: new Date(p.date * 1000).toISOString() });
  if (!p.media_group_id || !(await db.from("events").select("id").eq("kind", "post").contains("data", { group: p.media_group_id }).limit(1)).data?.length)
    await log("channel", "post", null, null, { id: p.message_id, group: p.media_group_id ?? null });
}
async function onChatMember(u: any) {
  if (u.chat?.id !== CHANNEL) return;
  const was = u.old_chat_member?.status, now = u.new_chat_member?.status, user = u.new_chat_member?.user;
  const inS = ["member", "administrator", "creator", "restricted"];
  if (!inS.includes(was) && inS.includes(now)) await log("channel", "join", user?.id, null, { name: user?.first_name, username: user?.username, via: u.invite_link?.name ?? u.invite_link?.invite_link ?? null });
  if (inS.includes(was) && !inS.includes(now)) await log("channel", "leave", user?.id, null, { name: user?.first_name, username: user?.username });
}
async function onReactionCount(r: any) {
  if (r.chat?.id !== CHANNEL) return;
  await db.from("channel_posts").update({ reactions: r.reactions, updated_at: new Date().toISOString() }).eq("message_id", r.message_id);
  await log("channel", "reaction", null, null, { id: r.message_id, reactions: r.reactions });
}

// ------------------------------------------------------------------ cron jobs
async function dailyReport() {
  const since = new Date(Date.now() - 864e5).toISOString();
  const { data: ev } = await db.from("events").select("source,kind,data").gte("at", since).limit(5000);
  const c = (s: string, k: string) => (ev ?? []).filter((e: any) => e.source === s && e.kind === k).length;
  const leftNames = (ev ?? []).filter((e: any) => e.kind === "leave").slice(0, 8).map((e: any) => (e.data?.username ? "@" + e.data.username : e.data?.name ?? "?"));
  const members = (await tg("getChatMemberCount", { chat_id: CHANNEL })).result;
  await send(ADMIN, `🌙 <b>Kunlik hisobot</b>\n\n📢 Kanal: ${members ?? "?"} obunachi\n➕ Qo'shildi: ${c("channel", "join")} · ➖ Chiqdi: ${c("channel", "leave")}${leftNames.length ? " (" + esc(leftNames.join(", ")) + ")" : ""}\n📝 Postlar: ${c("channel", "post")} · 💬 Izohlar: ${c("group", "comment")} · ❤️ Reaksiyalar: ${c("channel", "reaction")}\n💼 Biznes chat xabarlari: ${c("business", "message")}\n🤖 Bot: ${c("bot", "start")} start · ${c("bot", "referral")} taklif orqali · ${c("bot", "view") + c("app", "view")} ko'rish · ${c("bot", "offer") + c("app", "offer")} narx taklifi · ${c("bot", "order") + c("app", "order")} buyurtma · ${c("bot", "paid")} to'lov · ${c("bot", "feedback")} fikr\n\nBatafsil: /stats`);
}
async function warrantyJob() {
  const cutoff = new Date(Date.now() - 14 * 864e5).toISOString();
  const { data: os } = await db.from("orders").select("id,number,user_id,received_at,is_test,products(model)").eq("state", "received").is("warranty_notified_at", null).lt("received_at", cutoff).limit(50);
  for (const o of (os ?? []) as any[]) {
    await send(o.user_id, `🛡 <b>#${o.number}: 2 haftalik kafolat muddati tugadi.</b>\n${esc(o.products?.model ?? "")} sizga yoqyaptimi? Savol bo'lsa — yozing, doim yordam beramiz.\n\n🎁 Do'stlaringizni taklif qiling: har bir xarid uchun pul mukofoti.`, { reply_markup: { inline_keyboard: [[{ text: "🎁 Taklif havolam", callback_data: "ref" }]] } });
    await db.from("orders").update({ warranty_notified_at: new Date().toISOString() }).eq("id", o.id);
  }
  const { data: rs } = await db.from("referrals").select("id,referrer_id,friend_id,reward_uzs,order_id,orders(received_at,number,state)").eq("state", "bought").is("due_notified_at", null).limit(50);
  for (const r of (rs ?? []) as any[]) {
    if (!r.orders?.received_at || r.orders.received_at > cutoff || r.orders.state !== "received") continue;
    await send(ADMIN, `💸 <b>Taklif mukofoti to'lash vaqti</b>\nTaklif qilgan: ID ${r.referrer_id}\nDo'st: ID ${r.friend_id} (#${r.orders.number}, 14 kun o'tdi)\nSumma: <b>${som(r.reward_uzs ?? 150000)} so'm</b>`);
    await send(r.referrer_id, `🎉 Do'stingizning xaridi tasdiqlandi — sizga <b>${som(r.reward_uzs ?? 150000)} so'm</b> mukofot! Admin karta raqamingizni so'raydi.`, { message_effect_id: FX.party });
    await db.from("referrals").update({ state: "earned", due_notified_at: new Date().toISOString() }).eq("id", r.id);
  }
}
async function expireOrders() {
  const now = new Date().toISOString();
  const a = await db.from("orders").update({ state: "expired", updated_at: now }).eq("state", "await_pay").lt("reserved_until", now).select("id,number,user_id");
  const b = await db.from("orders").update({ state: "expired", updated_at: now }).eq("state", "reserved").eq("pay_mode", "on_pickup").lt("reserved_until", now).select("id,number,user_id");
  const c = await db.from("orders").update({ state: "expired", updated_at: now }).eq("state", "rejected").lt("reserved_until", now).select("id,number,user_id");
  for (const o of [...(a.data ?? []), ...(c.data ?? [])] as any[]) {
    await send(o.user_id, `⌛ #${o.number}: band qilish muddati tugadi, noutbuk yana sotuvda.\nAgar to'lovni qilgan bo'lsangiz — chekni ${LATE_PAY_HOURS} soat ichida yuboring: noutbuk hali bo'sh bo'lsa, buyurtmangiz davom etadi. Kerak bo'lsa, qaytadan buyurtma ham berishingiz mumkin.`,
      { reply_markup: { inline_keyboard: [[{ text: "💳 To'lagan edim — chek yuborish", callback_data: `paid:${o.id}` }]] } });
    await send(ADMIN, `⌛ #${o.number} muddati o'tdi.`);
  }
  for (const o of (b.data ?? []) as any[]) { await send(o.user_id, `⌛ #${o.number}: band qilish muddati tugadi. Noutbuk yana sotuvda — kerak bo'lsa, qaytadan buyurtma bering.`); await send(ADMIN, `⌛ #${o.number} muddati o'tdi.`); }
}

// ------------------------------------------------------------------ entry
Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const tok = url.searchParams.get("t");
    if (!tok || tok !== (await setting("selftest_token"))) return new Response("ok");
    if (url.searchParams.get("setup")) {
      const r = await tg("setWebhook", { url: HUB_URL, secret_token: await sha("hub:" + BOT), allowed_updates: ["message", "business_message", "business_connection", "callback_query", "inline_query", "channel_post", "chat_member", "my_chat_member", "message_reaction_count"] });
      // Public menu stays minimal while the shop is in test mode; testers get the full list.
      await tg("setMyCommands", { commands: (await live()) ? CUSTOMER_CMDS : [{ command: "start", description: "Boshlash" }] });
      const { data: ts } = await db.from("bot_testers").select("user_id,role").not("user_id", "is", null);
      const cmds = await Promise.all((ts ?? []).map((x: any) => syncCommands(x.user_id, x.role)));
      // Live shop: every user gets the Mini App as the chat menu button.
      const app = await appUrl();
      const menu = (await live()) && app ? await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Katalog", web_app: { url: app } } }) : null;
      return Response.json({ webhook: r, commands: cmds.map((c: any) => c.ok), menu });
    }
    if (url.searchParams.get("rollback")) return Response.json(await tg("setWebhook", { url: OLD_URL, secret_token: await sha("noutgo:" + BOT), allowed_updates: ["message", "business_message", "business_connection"] }));
    if (url.searchParams.get("cron") === "report") { await dailyReport(); return new Response("sent"); }
    if (url.searchParams.get("cron") === "expire") { await expireOrders(); return new Response("ok"); }
    if (url.searchParams.get("cron") === "warranty") { await warrantyJob(); return new Response("ok"); }
    if (url.searchParams.get("profile")) {
      const r = [
        await tg("setMyShortDescription", { short_description: "Noutbuk tanlang, solishtiring va buyurtma bering — BTS yoki Toshkentda olib ketish. noutgo.uz" }),
        await tg("setMyDescription", { description: "noutgo rasmiy boti — premium b/u noutbuklar.\n\nBu yerda siz:\n💻 sotuvdagi noutbuklarni rasm, narx va holati bilan ko'rasiz\n⚖️ modellarni solishtirasiz, byudjet bo'yicha tanlaysiz\n🛒 buyurtma berasiz: BTS — butun O'zbekiston, yoki Toshkentda olib ketish\n💳 kartaga to'laysiz, holat va BTS trek raqamini kuzatasiz\n✍️ adminga savol yuborasiz\n🎁 do'st taklif qilib, pul mukofoti olasiz\n\n🛡 2 hafta kafolat · original zaryadka\n🌐 noutgo.uz · 📷 instagram.com/noutgo.uz\n📞 +998 20 036 20 03" }),
        await tg("setMySettings", { supports_inline_queries: true, inline_query_placeholder: "do'stga taklifnoma" }),
      ];
      return Response.json(r);
    }
    return new Response("ok");
  }
  // Owner ops (token-protected): a short whitelist of Bot API calls for maintenance — reading chat info and
  // setting the control group's photo/description. POST ?t=<token>&ops=1 {method, body} ({photo_url} for setChatPhoto).
  if (url.searchParams.get("ops")) {
    const tok = url.searchParams.get("t");
    if (!tok || tok !== (await setting("selftest_token"))) return new Response("forbidden", { status: 403 });
    const { method, body = {} } = await req.json();
    const READ = ["getMe", "getWebhookInfo", "getChat", "getChatAdministrators", "getChatMemberCount", "getChatMember", "getMyCommands", "getMyDefaultAdministratorRights"];
    const g = await adminGroup((k) => setting(k));
    const own = [g?.id, GROUP, CHANNEL].filter(Boolean);
    if (READ.includes(method)) return Response.json(await tg(method, body));
    if (method === "ensureTopics") return Response.json(await ensureTopics());
    if (method === "ensureProfitTopic") return Response.json({ ok: true, topic: await ensureProfitTopic() });
    if (["setChatDescription", "setChatTitle"].includes(method) && own.includes(Number(body.chat_id))) return Response.json(await tg(method, body));
    if (method === "setChatPhoto" && Number(body.chat_id) === g?.id && /^https:\/\/noutgo\.uz\/app\/assets\//.test(body.photo_url ?? "")) {
      const img = await (await fetch(body.photo_url)).blob();
      const fd = new FormData(); fd.append("chat_id", String(g!.id)); fd.append("photo", img, "photo.png");
      return Response.json(await (await fetch(`https://api.telegram.org/bot${BOT}/setChatPhoto`, { method: "POST", body: fd })).json());
    }
    return Response.json({ ok: false, description: "method not allowed" }, { status: 400 });
  }
  // Self-test: POST ?t=<selftest token>&sim=1 with an update → the bot runs it for real against the DB but returns
  // the Bot API calls it would have made instead of sending them.
  if (url.searchParams.get("sim")) {
    const tok = url.searchParams.get("t");
    if (!tok || tok !== (await setting("selftest_token"))) return new Response("forbidden", { status: 403 });
    const calls: { method: string; body: unknown }[] = [];
    await runUpdate(await req.json(), calls);
    return Response.json(calls);
  }
  if (req.headers.get("x-telegram-bot-api-secret-token") !== (await sha("hub:" + BOT))) return new Response("forbidden", { status: 403 });
  const task = runUpdate(await req.json());
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(task);
  return new Response("ok");
});

function runUpdate(u: any, dry?: { method: string; body: unknown }[]) {
  const src = u.message ?? u.callback_query?.message;
  return ctx.run({ chat: src?.chat?.id, thread: src?.is_topic_message ? src.message_thread_id : undefined, dry }, async () => {
    try {
      if (u.business_message || u.business_connection) {
        const bm = u.business_message;
        if (bm && bm.from?.id !== ADMIN) {
          await log("business", "message", bm.from?.id);
          if (!(await allow(`biz:${bm.chat?.id}`, 15, 60))) { console.warn("flood: business", bm.chat?.id); return; } // AI stays silent; you still see the chat
        }
        return forward(u);
      }
      // Control group is owner-only: anyone else who joins (leaked invite link, added by someone) is removed at once.
      if (u.chat_member) {
        const cm = u.chat_member, g = await adminGroup((k) => setting(k)), who2 = cm.new_chat_member?.user;
        if (g?.id === cm.chat.id && who2 && !who2.is_bot && who2.id !== ADMIN && ["member", "restricted", "administrator"].includes(cm.new_chat_member.status)) {
          await tg("banChatMember", { chat_id: g.id, user_id: who2.id, revoke_messages: true });
          await tg("unbanChatMember", { chat_id: g.id, user_id: who2.id, only_if_banned: true });
          await log("bot", "control_group_intruder", who2.id, null, { name: who2.first_name, username: who2.username, by: cm.from?.id });
          return tg("sendMessage", { chat_id: g.id, message_thread_id: g.topics.errors, parse_mode: "HTML", text: `⚠️ Xatolar: boshqaruv guruhiga begona kishi kirdi va chiqarib yuborildi — ${esc(who2.first_name ?? "")}${who2.username ? " @" + esc(who2.username) : ""} (ID ${who2.id}). Taklif havolasini yangilang: guruh sozlamalari → Taklif havolalari → bekor qilish.` });
        }
      }
      // The bot was added to / removed from a chat. Only the owner may add it anywhere; any other group or channel
      // it is put into is left at once, so strangers can't pull shop data or notifications into their chats.
      if (u.my_chat_member) {
        const cm = u.my_chat_member, ch = cm.chat, st = cm.new_chat_member?.status;
        const known = [GROUP, CHANNEL].includes(ch.id) || (await adminGroup((k) => setting(k)))?.id === ch.id;
        await log("bot", "membership", cm.from?.id, null, { chat: ch.id, type: ch.type, title: ch.title, status: st, by_owner: cm.from?.id === ADMIN });
        if (ch.type !== "private" && ["member", "administrator"].includes(st) && !known) {
          if (cm.from?.id !== ADMIN) return tg("leaveChat", { chat_id: ch.id });
          return send(ch.id, "👋 Salom! Bu guruhni noutgo boshqaruv guruhi qilish uchun: guruh sozlamalarida <b>Topics</b> ni yoqing, botni <b>admin</b> qiling, so'ng /bind yuboring.");
        }
        return;
      }
      if (u.message) {
        const m = u.message, type = m.chat?.type;
        if (type === "private") {
          if (m.from?.id !== ADMIN && !(await allow(`pm:${m.from?.id}`, 20, 60))) { console.warn("flood: private", m.from?.id); return; }
          const t = await tester(m.from);
          const text: string = m.text ?? "";
          const cmd = text.split(/\s+/)[0].split("@")[0];
          if (!t) return forward(u);
          if ((LEGACY.includes(cmd) && t.role === "admin") || ((m.location || m.venue) && t.role === "admin") || text === "/start location") return forward(u);
          if (LEGACY.includes(cmd)) { m.text = "/yordam"; return onTesterMessage(m, t); }
          return onTesterMessage(m, t);
        }
        if (type === "supergroup" && m.chat.id !== GROUP) {
          const t = await tester(m.from);
          if (t?.role !== "admin") return;
          const g = await adminGroup((k) => setting(k));
          if (g?.id === m.chat.id || (m.text ?? "").startsWith("/bind")) return groupCommand(m, t);
          if ((m.text ?? "").startsWith("/") && (await allow(`unbound:${m.chat.id}`, 1, 600))) return send(m.chat.id, "Bu guruh boshqaruv guruhi emas. Shu guruhni ulash uchun /bind yuboring (oldingi guruh o'chadi).");
          return;
        }
        if (type === "group" || type === "supergroup") {
          if (m.chat.id !== GROUP) return; // only the channel's discussion group is relayed
          if (m.chat.id === GROUP && !m.is_automatic_forward && m.from?.id !== ADMIN && !m.sender_chat) {
            await log("group", "comment", m.from?.id, null, { len: (m.text ?? "").length });
            if (!(await allow(`grp:${m.from?.id}`, 6, 60))) { console.warn("flood: group", m.from?.id); return; }
          }
          return forward(u);
        }
        return;
      }
      if (u.callback_query) {
        if (u.callback_query.from?.id !== ADMIN && !(await allow(`cb:${u.callback_query.from?.id}`, 40, 60))) return tg("answerCallbackQuery", { callback_query_id: u.callback_query.id, text: "Biroz kuting 🙏" });
        return onCallback(u.callback_query);
      }
      if (u.inline_query) return onInline(u.inline_query);
      if (u.channel_post) return onChannelPost(u.channel_post);
      if (u.chat_member) return onChatMember(u.chat_member);
      if (u.message_reaction_count) return onReactionCount(u.message_reaction_count);
    } catch (e) { console.error("hub error", e); dry?.push({ method: "ERROR", body: String((e as Error)?.stack ?? e) }); }
  });
}
