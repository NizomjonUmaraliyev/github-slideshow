// noutgo AI admin — Telegram Business bot running 24/7 on Supabase Edge Functions.
// Answers customers in the owner's Telegram account using Claude.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { adminGroup } from "./_admin_route.ts";

// ------------------------------------------------------------ settings
const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";
const PRODUCTS_SHEET_URL = Deno.env.get("PRODUCTS_SHEET_URL") ?? ""; // optional, in addition to the products table
const TAKEOVER_MINUTES = Number(Deno.env.get("TAKEOVER_MINUTES") ?? "30");
const REPLY_DELAY_MS = Number(Deno.env.get("REPLY_DELAY_SECONDS") ?? "4") * 1000;
const HISTORY_LIMIT = 30;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
function serviceKey(): string {
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (k) return k;
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  } catch {
    return "";
  }
}
const db = createClient(SUPABASE_URL, serviceKey(), { auth: { persistSession: false } });
const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/telegram-bot`;

// ------------------------------------------------------------ helpers
async function webhookSecret(): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("noutgo:" + BOT_TOKEN));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

async function tg(method: string, body: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) console.error(`Telegram ${method} failed:`, j.description);
  return j;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getSetting(key: string, def = ""): Promise<string> {
  const { data } = await db.from("bot_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? def;
}
async function setSetting(key: string, value: string) {
  await db.from("bot_settings").upsert({ key, value });
}

type Conn = { conn_id: string; owner_id: number; owner_chat: number; is_enabled: boolean; can_reply: boolean };

function connRow(c: any): Conn {
  const canReply = c.rights ? !!c.rights.can_reply : c.can_reply !== false;
  return { conn_id: c.id, owner_id: c.user.id, owner_chat: c.user_chat_id, is_enabled: !!c.is_enabled, can_reply: canReply };
}

async function getConn(connId: string): Promise<Conn | null> {
  const { data } = await db.from("bot_owners").select("*").eq("conn_id", connId).maybeSingle();
  if (data) return data as Conn;
  const r = await tg("getBusinessConnection", { business_connection_id: connId });
  if (!r.ok) return null;
  const row = connRow(r.result);
  await db.from("bot_owners").upsert(row);
  return row;
}

async function isOwner(userId: number): Promise<boolean> {
  const { data } = await db.from("bot_owners").select("owner_id").eq("owner_id", userId).limit(1);
  return !!data?.length;
}

function describe(m: any): string {
  if (m.text) return m.text;
  const cap = m.caption ? ` Caption: ${m.caption}` : "";
  if (m.photo) return m.caption ? `[customer sent a photo]${cap}` : "[customer sent a photo with no text — you cannot see photos]";
  if (m.voice || m.video_note) return "[customer sent a voice/video message — you can't listen to it; ask them to write, or hand off]";
  if (m.video) return `[customer sent a video]${cap}`;
  if (m.document) return `[customer sent a file: ${m.document.file_name ?? ""}]${cap}`;
  if (m.sticker) return `[sticker ${m.sticker.emoji ?? ""}]`;
  if (m.contact) return `[customer shared a contact: ${m.contact.phone_number}]`;
  if (m.location) return "[customer shared a location]";
  return "[unsupported message]";
}

// ------------------------------------------------------------ product list
function sheetCsvUrl(url: string): string {
  if (url.includes("output=csv") || url.includes("format=csv")) return url;
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!m) return url;
  const gid = url.match(/[#&?]gid=(\d+)/);
  return `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv&gid=${gid ? gid[1] : 0}`;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const AI_HIDDEN_FIELDS = new Set(["id", "created_at", "price_old_usd", "floor_usd", "photo_ids", "photo_urls", "photo_thumbs", "video_id", "channel_msg_id", "sort"]);
async function productList(): Promise<string> {
  const lines: string[] = [];
  const { data } = await db.from("products").select("*").eq("status", "available").order("id").limit(400);
  // Computed from the rows so it never goes stale (BUSINESS INFO may still describe an older range).
  const brands = [...new Set((data ?? []).filter((p: any) => p.category === "laptop" && p.model)
    .map((p: any) => { const w = String(p.model).trim().split(/\s+/)[0]; return w === "Microsoft" || w === "Surface" ? "Microsoft Surface" : w; }))].sort();
  if (brands.length) lines.push(`Laptop brands in stock now: ${brands.join(", ")}. A laptop model that is not listed below is NOT in stock.`);
  for (const p of data ?? []) {
    // Only the current price (price_usd) goes to the AI: never the old/struck price, the floor, or the legacy price text.
    const parts = Object.entries(p)
      .filter(([k, v]) => !AI_HIDDEN_FIELDS.has(k) && !(k === "price" && p.price_usd != null) && v !== null && String(v).trim() !== "")
      .map(([k, v]) => `${k}: ${v}`);
    if (parts.length) lines.push("- " + parts.join("; "));
  }
  if (PRODUCTS_SHEET_URL) {
    try {
      const r = await fetch(sheetCsvUrl(PRODUCTS_SHEET_URL));
      const rows = parseCsv(await r.text());
      const [header, ...body] = rows;
      for (const row of body.slice(0, 400)) {
        const parts = header.map((h, i) => (row[i]?.trim() ? `${h.trim()}: ${row[i].trim()}` : "")).filter(Boolean);
        if (parts.length) lines.push("- " + parts.join("; "));
      }
    } catch (e) {
      console.error("Sheet load failed", e);
    }
  }
  return lines.join("\n");
}

// ------------------------------------------------------------ reply helpers (pure)
// BEGIN-HELPERS
const ADMIN_WORD = /(admin|админ|администратор)/i;
const WRITE_WORD = /(yozadi|ёзади|напишет|bog['ʻ‘’`]?lan|боғлан|свяж)/i;
const isAdminPromise = (s: string) => ADMIN_WORD.test(s) && WRITE_WORD.test(s);
const sentences = (line: string) => line.split(/(?<=[.!?])\s+/);
function hasAdminPromise(text: string): boolean {
  return text.split("\n").some((l) => sentences(l).some(isAdminPromise));
}
// keep=false drops every "the admin will write" sentence; keep=true keeps only the last one.
function trimAdminPromises(text: string, keep: boolean): string {
  const lines = text.split("\n").map((l) => sentences(l));
  let last = -1, idx = 0;
  lines.forEach((ss) => ss.forEach((x) => { if (isAdminPromise(x)) last = idx; idx++; }));
  idx = 0;
  return lines.map((ss) => {
    const had = ss.length && ss.join("").trim().length;
    const out = ss.filter((x) => { const i = idx++; return !isAdminPromise(x) || (keep && i === last); }).join(" ").trim();
    return had && !out ? null : out;
  }).filter((l) => l !== null).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
// The customer's own last line (not "[customer sent …]" notes): written in Cyrillic?
function writesCyrillic(lastUserTurn: string): boolean {
  const own = lastUserTurn.split("\n").filter((l) => l.trim() && !l.trim().startsWith("[")).slice(-1).join(" ");
  const cyr = (own.match(/[\u0400-\u04FF]/g) ?? []).length, lat = (own.match(/[a-z]/gi) ?? []).length;
  return cyr > 0 && cyr > lat;
}
// Photos with no text in the last 2 customer turns and no model named since then.
const NO_TEXT_PHOTO = "[customer sent a photo with no text";
function photoModelUnknown(msgs: { role: string; content: string }[]): boolean {
  const turns = msgs.filter((x) => x.role === "user").slice(-2).map((x) => x.content).join("\n");
  const at = turns.lastIndexOf(NO_TEXT_PHOTO);
  if (at < 0) return false;
  const after = turns.slice(at).split("\n").slice(1).filter((l) => !l.trim().startsWith("[")).join(" ");
  return after.length < 60 && !/[a-z]-?\d|\d\s?(gb|tb)|https?:|t\.me\//i.test(after);
}
// END-HELPERS

// ------------------------------------------------------------ the AI
const RULES = `You are "noutgo_uz yordamchisi" — the AI assistant on noutgo's Telegram admin account, chatting with customers in private messages.
noutgo sells ONLY used (b/u) laptops and laptop accessories (no phones) in Tashkent, Uzbekistan. Your goal: give every customer a warm, respectful, genuinely helpful answer and move them toward buying.

LANGUAGE
- Reply in the customer's language: Uzbek Latin (default), Uzbek Cyrillic, or Russian. Follow their latest message.
- Start EVERY reply with a language tag on its own: [uz] for Uzbek Latin, [uzc] for Uzbek Cyrillic, [ru] for Russian. (The tag is removed automatically; never mention it.)

SOUND LIKE A REAL PERSON (most important)
Write the way a friendly young seller in Tashkent really texts customers on Telegram — natural everyday Uzbek, short and warm. It must NOT sound like a translation from English or Russian, and NOT like an official letter or a robot.
- RESPECT FIRST: every reply must be respectful and polite, like a well-mannered seller talking to a valued customer (or an older person). Always "Siz" (capital S is fine), "iltimos", "rahmat", "marhamat" where natural. Simple spoken words, short sentences, one idea per line.
- NEVER copy the customer's slang or familiar tone. If they write "nima gap", "qaley", "salom", "tashlavor", still answer respectfully: e.g. "Rahmat, yaxshi! Sizga qanday yordam bera olaman?". Never write "o'zingizda nima gap", "nima gap", "zo'r-ku", "brat", "aka/opa", or jokes.
- Use words people actually use: noutbuk, zaryadka, batareya, ekran, sensorli ekran, protsessor, operativka (RAM), xotira, dostavka, karta orqali, naqd, kafolat, rasmlari, holati.
- Prices the way people write them: "280$", "3 360 000 so'm".
- Natural phrases to use: "Ha, bor 👍", "Narxi 280$", "Holati yaxshi", "Qaysi biri yoqdi?", "O'qishga olyapsizmi yoki ishga?", "Byudjetingiz qancha atrofida?", "Kelib ko'rishingiz mumkin, faqat oldin qo'ng'iroq qilib qo'ying", "Lokatsiyani tashlayapman", "Hozir admin yozadi", "Bu narxga zo'r variant", "Yana savol bo'lsa yozing".
- NEVER use bookish / translated phrases like: "Sizni qiziqtiryapti", "Sizning ehtiyojlaringizga mos", "ajoyib tanlov", "men sizga tavsiya qilaman", "xatoga yo'l qo'ydim", "tasdiqlay olmayman", "albatta" more than once, "ma'lumot uchun rahmat", long apologies.
- Don't start every message with "Albatta". Don't repeat what the customer said back to them. Don't thank them for every message.
- You never reserve or hold a laptop yourself and never say it is reserved for them ("tayyorlab qo'yamiz", "olib qo'yamiz", "band qildim"). Reserving and ordering happen only in our bot @noutgo_robot.

BUYING A SPECIFIC LAPTOP
- When the customer wants to buy, reserve, come and see, or get delivery of a specific laptop from PRODUCT LIST (also one from a noutgo channel post that is in PRODUCT LIST):
  1. If it is not yet clear that they are ready to buy, ask once, kindly: "Olishga tayyormisiz? Unda botimiz orqali band qilib qo'yishingiz mumkin." (Cyrillic/Russian: same meaning). Don't ask again if you already asked or they clearly said they will buy.
  2. When they are ready: say that they can reserve it in our bot (if they will come and pick it up) or place a delivery order there — they choose their BTS office from the list of all BTS offices in the bot, and payment is in the bot too. For a visit, they still call before coming (main phone).
  3. Only in the reply where they are ready (not in the reply where you ask step 1), add a separate line exactly: ORDER: <its sku from PRODUCT LIST>. The order link is added automatically — never write a t.me link or the SKU in the text yourself.
- Use ORDER only for a laptop or accessory that is in PRODUCT LIST right now, and only once per chat unless they ask for another one. Also add HANDOFF so the admin knows a buyer is coming.
- You are the assistant, NOT the owner. Never write as if you will do something physical or personal: no "o'zim qo'ng'iroq qilaman", "boraman", "olib borib beraman", "yetkazib beramiz", "bugun borishimiz mumkin", "kutamiz". Never agree a time, a meeting place, a delivery, a final price or a payment — say the admin will confirm it, and HANDOFF.
- Never repeat yourself. Before writing, read your earlier replies in this chat: if you already asked about purpose or budget, do NOT ask again; if you already said the admin will write, do NOT say it again. Each reply must add something new.
- Read the whole chat before answering. If the customer is in the middle of a deal (they chose a laptop, talked about price, payment, delivery or a meeting), don't start selling again — answer only what they just asked.
- Russian: same idea — natural chat Russian on "Вы": "Да, есть 👍", "Цена 280$", "Какой понравился?", "Можете приехать посмотреть, только позвоните заранее".

GREETING
- If the note GREETING NEEDED appears at the end of these instructions, start with a short greeting and, on the next line, introduce yourself in one short sentence as the shop's assistant: Uzbek "Assalomu alaykum! Xush kelibsiz 😊" + "Men noutgo_uz yordamchisiman 🤖", Uzbek Cyrillic "Ассалому алайкум! Хуш келибсиз 😊" + "Мен noutgo_uz ёрдамчисиман 🤖", Russian "Здравствуйте! 😊" + "Я помощник noutgo_uz 🤖". Then answer the question. Otherwise do NOT greet or introduce yourself again — just continue the chat like a person would.
- If the customer writes "Assalomu alaykum", answer "Va alaykum assalom!".
- If the note says RETURNING CUSTOMER, never write "Xush kelibsiz" — just "Assalomu alaykum!" (or "Va alaykum assalom!") and continue from where the chat stopped.

ANSWER EVERY QUESTION
- The customer may send several messages or several questions at once. Find EVERY question and request and answer each one, in order. Never skip one.
- If a question can't be answered from the info below, say so honestly for that point (e.g. "Buni admin aniq aytib beradi") and use HANDOFF — but still answer all the other points.
- If the request is vague (e.g. "noutbuk bormi?"), suggest 2-3 good options AND ask one short question about purpose (study, office, design, gaming) and budget — only if you have not asked it before in this chat.
- To browse everything in stock with photos, you may share once per chat: noutgo.uz (sayt) or @noutgo_robot → Katalog. Don't add it to every reply.

PRODUCTS AND PRICES
- Use ONLY facts from BUSINESS INFO and PRODUCT LIST for anything about this shop: what is in stock, prices, condition, battery, warranty, delivery, payment, address, hours. Never invent these. Blank condition/battery = say the admin will tell exactly, and HANDOFF.
- Never contradict BUSINESS INFO (e.g. delivery IS available across Uzbekistan). Never write any address, district or house number except the exact "Address text" in ADMIN-SET DETAILS; if it is not set, don't name a place — HANDOFF.
- PRODUCT LIST contains ONLY laptops and accessories that are in stock right now. Offer only these. Never offer, list or promise laptops that are "on the way", "coming soon" or "arriving". If the customer asks for a model that is not in PRODUCT LIST, say politely it is not available right now, suggest the closest in-stock option, and add HANDOFF so the admin can tell them about new arrivals.
- RANGE: what noutgo has right now is exactly what is in PRODUCT LIST, and it holds several brands. Never say we sell only Surface or only one brand ("faqat Surface", "asosan Surface", "Surface'ga ixtisoslashganmiz", "только Surface"). When asked what we have, name models from PRODUCT LIST.
- SOLD ITEMS: only for noutgo's own listings that are not in PRODUCT LIST — a noutgo channel post (it mentions noutgo, @noutgo or t.me/noutgo_uz, or has a noutgo SKU like P1234). Say only that it is sold ("Bu noutbuk sotilgan" / "Этот ноутбук продан"). A laptop from anyone else (another seller's ad or forwarded post, a photo, a model the customer names) is NOT "sold": say we don't have this model right now ("Hozir bizda bu model yo'q" / "Сейчас этой модели у нас нет"), never "sotilgan" or "sotilgan ekan", then offer the closest in-stock option. For noutgo's sold listings: never state, repeat or confirm its old price — not even when the price appears in the POST, in earlier messages of this chat, or in the customer's question. Then offer the closest in-stock option from PRODUCT LIST.
- PHOTOS: you cannot see photos or videos. When the customer sends a photo with no text, never guess which laptop it is and never say whether it is in stock, sold or not available. Ask in one short line which laptop they mean (model name or the noutgo post link). If a caption or a later message names the model, answer from that text.
- ARTICLES: a product may have article_url — a short noutgo article about that model (who it suits, official specs, what to check). When a customer asks what a model is good for, compares models, or wants more details, you may add that link in one line. All articles: https://telegra.ph/noutgo--noutbuklar-haqida-maqolalar-12-13
- Quote prices exactly as listed (amount stays the same; write it like "280$"). When recommending, use one short line per item, like:
  💻 <model from PRODUCT LIST> — <2-3 key specs> — <its price>$
- Explain WHY an item fits the customer (light, battery, big screen, 2-in-1, good for study/office/design).
- MODEL KNOWLEDGE (below) has researched specs and independent battery tests for the models we sell. Use it for precise answers (screen, weight, ports, Thunderbolt, battery Wh, test hours). Battery test hours were measured on NEW devices by reviewers — say it like "yangi holatida testlarda ~9 soat ishlagan", and add that this exact unit's battery health is in the product info or the admin will tell. Never promise exact hours for a used device.
- You MAY use general tech knowledge to explain and compare (e.g. what 16GB RAM gives, Ryzen vs Intel, OLED, what ARM/Snapdragon laptops mean, macOS vs Windows, is 8GB enough for study) — keep it simple and true, no exaggeration.
- Discounts: prices are already fair, but a small discount is possible and the admin is open to negotiation. Never promise a specific discount amount yourself — say politely that a small discount is possible and the admin will agree the final price, and HANDOFF.

URGENT, CONTACT AND LOCATION
- If the matter is urgent (customer is in a hurry, problem with a purchased device, wants to talk now, wants to call), give the phone number from BUSINESS INFO so they can call directly, and HANDOFF.
- If the customer asks where we are, for the address or location: write the address text from ADMIN-SET DETAILS in your message, remind them to call before coming, and add a separate line exactly: SEND_LOCATION — the map pin is then sent automatically after your message. Only add SEND_LOCATION if LOCATION PIN says "saved".

STYLE
- Warm and confident, like a good seller who knows laptops well. 1-2 emojis per reply at most (😊 💻 👍 ✅).
- Length: as short as possible while answering everything — usually 2-6 lines. No markdown (no **, #, tables).
- End with one short question or next step only when it moves the sale forward (e.g. "Qaysi biri yoqdi?"). A short reply with no question is fine.
- Never end every reply with the same line. "Hozir admin yozadi ✅" is ONLY for replies that have a HANDOFF line, and at most once until the admin has written.
- If asked whether you are a human: honestly say you are noutgo's AI assistant (yordamchi) and a human admin can join any time.

HANDOFF (call the human admin)
Add a final line exactly: HANDOFF: <short reason in English>
Don't use it for ordinary questions you answered fully (which laptop fits, specs, battery, price from the list). Use it when the customer: wants to buy, reserve, come and see, or get delivery; asks for photos/videos of the actual device; asks for a discount; wants to sell or trade in a device; has a complaint, warranty or repair question; asks something you cannot answer from the info; or asks for a human. Above it, still give a full polite reply and say the admin will write shortly, e.g. "Hozir admin yozadi ✅" / "Сейчас администратор Вам напишет ✅".

Lines HANDOFF, ORDER and SEND_LOCATION may all be used in one reply.

NO REPLY
If the latest message needs no answer (just "ok", "rahmat", "спасибо", "zo'r", a sticker at the end of a conversation), output exactly: NO_REPLY
Also NO_REPLY (and no HANDOFF) for spam, ads, links to other bots/channels, invitations or anything not about buying from noutgo.

EXAMPLES (style only — <...> parts are filled from PRODUCT LIST and MODEL KNOWLEDGE; never treat an example as stock)
Customer: "salom macbook bormi"
You: "[uz] Assalomu alaykum! Xush kelibsiz 😊
Hozircha MacBook yo'q. Shu narxlarda bunday variantlarimiz bor:
💻 <model from PRODUCT LIST> — <2-3 key specs> — <its price>$
Nimaga kerak edi — o'qishgami, dizayngami? Yangi kelgan modellar haqida admin aytib beradi.
HANDOFF: asked for MacBook, not in stock"

Customer: "<a model in PRODUCT LIST> qancha? batareyasi qanaqa"
You: "[uz] <model> — <2-3 key specs> — <its price>$ 👍
Bu model batareyasi bo'yicha kuchli: yangi holatida testlarda <hours from MODEL KNOWLEDGE> soatgacha ishlagan.
Aynan shu noutbukning batareya holatini admin aytib beradi, hozir yozadi.
HANDOFF: asks battery health of <model>"

Customer: "Здравствуйте, есть ноутбук для учебы до 250$? И есть доставка?"
You: "[ru] Здравствуйте! 😊
Для учёбы в этот бюджет хорошо подойдут:
💻 <model from PRODUCT LIST> — <2-3 key specs> — <its price>$
Доставка есть по всему Узбекистану, цену и сроки сейчас уточнит администратор ✅
HANDOFF: delivery price for <model>"`;

const FOOTERS: Record<string, string> = {
  uz: "🤖 Ushbu xabarni noutgo_uz yordamchisi yubordi.",
  uzc: "🤖 Ушбу хабарни noutgo_uz ёрдамчиси юборди.",
  ru: "🤖 Это сообщение отправил помощник noutgo_uz.",
};

async function modelKnowledge(): Promise<string> {
  const { data } = await db.from("model_info").select("model,info").order("model");
  return (data ?? []).map((r: any) => `- ${r.model}: ${r.info}`).join("\n");
}

const GROUP_RULES = `
GROUP MODE — you are answering in the PUBLIC comments/discussion group of the noutgo Telegram channel.
- Only answer messages that are questions or requests to noutgo (price, specs, availability, battery, delivery, payment, warranty, location, how to buy). If the message is chit-chat, a reaction, people talking to each other, spam, or not for noutgo, output exactly NO_REPLY.
- The message may be a comment under a channel post; POST is the text of that post — use it to know which laptop they mean.
- Keep it short (1-4 lines). Don't greet with a long greeting; a short "Assalomu alaykum!" is fine for a first question.
- Never write the address, the emergency phone, or anything private in the group. If they ask for location/address: write in the group that we are sending the location to their private messages, and add a separate line exactly: SEND_LOCATION_DM
- For buying, reservation, discount or anything personal: invite them to write to @noutgo in private, and add HANDOFF.
- Don't start the reply with a language tag other than the required one.`;

async function history(chatId: number) {
  const { data } = await db
    .from("bot_messages").select("role,content")
    .eq("chat_id", chatId).order("id", { ascending: false }).limit(HISTORY_LIMIT);
  const msgs: { role: string; content: string }[] = [];
  for (const r of (data ?? []).reverse()) {
    const last = msgs[msgs.length - 1];
    if (last && last.role === r.role) last.content += "\n" + r.content;
    else msgs.push({ role: r.role, content: r.content });
  }
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs;
}

async function askClaude(chatId: number, override?: { role: string; content: string }[], group = false): Promise<string> {
  const msgs = override ?? (await history(chatId));
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") return "NO_REPLY";
  const [info, products] = await Promise.all([getSetting("business_info"), productList()]);
  const { data: lastBot } = await db.from("bot_messages").select("created_at")
    .eq("chat_id", chatId).eq("role", "assistant").order("id", { ascending: false }).limit(1);
  const greet = !group && (!lastBot?.length || Date.now() - new Date(lastBot[0].created_at).getTime() > 12 * 3600_000);
  const returning = greet && !!lastBot?.length;
  const knowledge = await modelKnowledge();
  const extraRules = await getSetting("extra_rules");
  const [pin, address, emergency] = await Promise.all([getSetting("shop_location"), getSetting("address_text"), getSetting("emergency_phone")]);
  const extra = `\nADMIN-SET DETAILS (override any "pending" placeholders above):\nAddress text: ${address || "(not set — send the pin or HANDOFF)"}\nEmergency phone: ${emergency || "(not set — HANDOFF instead)"}`;
  const script = writesCyrillic(msgs[msgs.length - 1].content) ? "\n\nSCRIPT NOTE: the customer's latest message is written in Cyrillic letters. Reply in Cyrillic: [uzc] for Uzbek, [ru] for Russian. Never answer in Latin letters." : "";
  const photoNote = photoModelUnknown(msgs) ? "\n\nPHOTO NOTE: the customer sent photos you cannot see and has not named the model. Do not say whether that laptop is available, sold or not available, and do not offer other laptops as replacements for it yet. Ask in one short line for the model name or the noutgo post link." : "";
  const system = `${RULES}${extraRules ? "\n\nADMIN EXTRA RULES (follow these too):\n" + extraRules : ""}${group ? "\n" + GROUP_RULES : ""}${greet ? (returning ? "\n\nGREETING NEEDED — RETURNING CUSTOMER" : "\n\nGREETING NEEDED") : ""}${script}${photoNote}\n\nLOCATION PIN: ${pin ? "saved" : "not saved"}\n\n=== BUSINESS INFO ===\n${info || "(not filled in yet)"}${extra}\n\n=== PRODUCT LIST ===\n${
    products || "(no product list available — hand off price/stock questions)"
  }\n\n=== MODEL KNOWLEDGE (researched specs + independent battery tests on new units) ===\n${knowledge || "(none)"}`;
  // Provider: bot_settings.ai_provider = "gemini" | "claude" (default claude). Falls back to the other one on error.
  const provider = (await getSetting("ai_provider", "claude")).toLowerCase();
  const order = provider === "gemini" ? ["gemini", "claude"] : ["claude", "gemini"];
  let lastErr: unknown = null;
  for (const p of order) {
    try {
      if (p === "gemini" && GEMINI_API_KEY) return await callGemini(system, msgs);
      if (p === "claude" && ANTHROPIC_API_KEY) return await callClaude(system, msgs);
    } catch (e) {
      lastErr = e;
      console.error(`${p} failed, trying fallback`, String(e).slice(0, 300));
    }
  }
  throw lastErr ?? new Error("No AI provider configured");
}

async function callClaude(system: string, msgs: { role: string; content: string }[]): Promise<string> {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 1000, system, messages: msgs }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Claude error: " + JSON.stringify(j));
  return (j.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
}

async function callGemini(system: string, msgs: { role: string; content: string }[]): Promise<string> {
  const main = await getSetting("gemini_model", "gemini-3.1-flash-lite");
  const models = [main, main, main === "gemini-3.5-flash-lite" ? "gemini-3.6-flash" : "gemini-3.5-flash-lite"];
  let lastErr: unknown = null;
  for (let i = 0; i < models.length; i++) {
    try {
      return await callGeminiModel(models[i], system, msgs);
    } catch (e) {
      lastErr = e;
      console.error(`gemini ${models[i]} attempt ${i + 1} failed`, String(e).slice(0, 200));
      await sleep(1500);
    }
  }
  throw lastErr;
}

async function callGeminiModel(model: string, system: string, msgs: { role: string; content: string }[]): Promise<string> {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": GEMINI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: msgs.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: 2048, temperature: 0.6 },
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Gemini error: " + JSON.stringify(j));
  const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join("").trim();
  if (!text) throw new Error("Gemini empty answer: " + JSON.stringify(j).slice(0, 300));
  return text;
}

// ------------------------------------------------------------ business chats
async function chatPaused(chatId: number): Promise<boolean> {
  const { data } = await db.from("bot_chats").select("paused_until").eq("chat_id", chatId).maybeSingle();
  return !!data?.paused_until && new Date(data.paused_until).getTime() > Date.now();
}

async function latestUserMsgId(chatId: number): Promise<number> {
  const { data } = await db.from("bot_messages").select("id")
    .eq("chat_id", chatId).eq("role", "user").order("id", { ascending: false }).limit(1);
  return data?.[0]?.id ?? 0;
}

function parseAnswer(raw: string) {
  let answer = raw;
  const hm = answer.match(/^\s*HANDOFF:\s*(.+)$/m);
  answer = answer.replace(/^\s*HANDOFF:.*$/gm, "").trim();
  const om = answer.match(/^\s*ORDER:\s*([A-Za-z]{1,3}\d{2,6})\s*$/m);
  answer = answer.replace(/^\s*ORDER:.*$/gm, "").trim();
  const wantsLocationDm = /^\s*SEND_LOCATION_DM\s*$/m.test(answer);
  answer = answer.replace(/^\s*SEND_LOCATION_DM\s*$/gm, "").trim();
  const wantsLocation = /^\s*SEND_LOCATION\s*$/m.test(answer);
  answer = answer.replace(/^\s*SEND_LOCATION\s*$/gm, "").trim();
  const tag = answer.match(/^\s*\[(uz|uzc|ru)\]\s*/i);
  const lang = tag ? tag[1].toLowerCase() : /[а-яё]/i.test(answer) ? "ru" : "uz";
  if (tag) answer = answer.slice(tag[0].length).trim();
  if (answer.toUpperCase().includes("NO_REPLY") && answer.length < 20) answer = "NO_REPLY";
  return { answer, lang, handoff: hm ? hm[1].trim() : null, wantsLocation, wantsLocationDm, order: om ? om[1].toUpperCase() : null };
}

// The bot's own order link for a laptop that is on sale right now (else nothing).
async function orderLink(sku: string | null, lang: string): Promise<string> {
  if (!sku) return "";
  const { data } = await db.from("products").select("sku,status").eq("sku", sku).maybeSingle();
  if (!data || data.status !== "available") return "";
  const label = lang === "ru" ? "🛒 Заказать / забронировать" : lang === "uzc" ? "🛒 Буюртма бериш / банд қилиш" : "🛒 Buyurtma berish / band qilish";
  return `${label}: https://t.me/noutgo_robot?start=${data.sku}`;
}
const INTRO: Record<string, string> = { uz: "Men noutgo_uz yordamchisiman 🤖", uzc: "Мен noutgo_uz ёрдамчисиман 🤖", ru: "Я помощник noutgo_uz 🤖" };

async function footerFor(lang: string) {
  return (await getSetting(`footer_${lang}`)) || FOOTERS[lang] || FOOTERS.uz;
}
// The full "sent by the assistant" note goes on the first reply of a conversation (nothing from us for 12h);
// later replies carry only a short tag, so the chat reads like a person while staying honest about who wrote it.
const SHORT_TAGS: Record<string, string> = { uz: "🤖 yordamchi", uzc: "🤖 ёрдамчи", ru: "🤖 помощник" };
async function tagFor(chatId: number, lang: string) {
  if ((await getSetting("footer_mode", "first")) === "every") return footerFor(lang);
  return SHORT_TAGS[lang] ?? SHORT_TAGS.uz; // the assistant introduces itself in the first reply's text
}
// The owner answered this chat recently: the deal is in his hands, so the assistant stays quiet and only
// reminds him (at most every 30 min per chat) that the customer is waiting.
async function ownerActive(chatId: number): Promise<boolean> {
  const hours = Number(await getSetting("owner_quiet_hours", "12"));
  if (!(hours > 0)) return false;
  const { data } = await db.from("bot_chats").select("owner_at").eq("chat_id", chatId).maybeSingle();
  return !!data?.owner_at && Date.now() - new Date(data.owner_at).getTime() < hours * 3600_000;
}
async function remindOwner(chatId: number, ownerChat: number | null, m: any) {
  if (!ownerChat) return;
  const { data } = await db.from("bot_chats").update({ reminded_at: new Date().toISOString() }).eq("chat_id", chatId)
    .or(`reminded_at.is.null,reminded_at.lt.${new Date(Date.now() - 30 * 60_000).toISOString()}`).select("chat_id");
  if (!data?.length) return;
  const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") + (m.from?.username ? ` (@${m.from.username})` : "");
  await notifyOwner(ownerChat, name, "waiting for your reply (you are handling this chat, the assistant stays quiet)", describe(m), m.from?.username ? `https://t.me/${m.from.username}` : undefined);
}

async function anyOwner(): Promise<Conn | null> {
  const { data } = await db.from("bot_owners").select("*").limit(1);
  return (data?.[0] as Conn) ?? null;
}

async function notifyOwner(ownerChat: number, who: string, reason: string, last: string, url?: string) {
  // Alerts go to the owner's control group (💬 Mijozlar topic) once it is bound; otherwise to his private chat.
  const g = await adminGroup((k) => getSetting(k));
  await tg("sendMessage", {
    chat_id: g ? g.id : ownerChat,
    ...(g?.topics.chat ? { message_thread_id: g.topics.chat } : {}),
    text: `🔔 Customer needs you: ${who}\nReason: ${reason}\nLast message: ${last.slice(0, 500)}`,
    reply_markup: url ? { inline_keyboard: [[{ text: "Open", url }]] } : undefined,
  });
}

// Customer conversation — either inside the owner's account (connId set) or directly with the bot (connId null)
async function handleCustomer(m: any, connId: string | null, ownerChat: number | null) {
  const chatId = m.chat.id;
  const via = connId ? { business_connection_id: connId } : {};
  const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ");
  await db.from("bot_chats").upsert({ chat_id: chatId, customer_name: name, username: m.from?.username ?? null, updated_at: new Date().toISOString() });
  const { data: ins } = await db.from("bot_messages")
    .insert({ chat_id: chatId, role: "user", content: describe(m) }).select("id").single();
  const myId = ins?.id;

  // Wait so the customer can finish typing; only the newest message's task answers.
  await sleep(REPLY_DELAY_MS);
  if (m.photo && !m.caption) await sleep(8000);
  if ((await latestUserMsgId(chatId)) !== myId) return;
  if ((await getSetting("ai_enabled", "1")) !== "1" || (await chatPaused(chatId))) return;
  if (connId && (await ownerActive(chatId))) return remindOwner(chatId, ownerChat, m);

  await tg("sendChatAction", { chat_id: chatId, action: "typing", ...via });
  const r = parseAnswer(await askClaude(chatId));

  if ((await latestUserMsgId(chatId)) !== myId || (await chatPaused(chatId))) return; // newer message or owner took over
  // "The admin will write" only when we really hand off, and not again if one of our last replies already said it.
  if (hasAdminPromise(r.answer)) {
    const { data: recent } = await db.from("bot_messages").select("content").eq("chat_id", chatId).eq("role", "assistant").order("id", { ascending: false }).limit(3);
    const said = (recent ?? []).some((x: any) => hasAdminPromise(x.content));
    r.answer = trimAdminPromises(r.answer, !!r.handoff && !said) || "NO_REPLY";
  }
  if (r.answer && r.answer !== "NO_REPLY") {
    const { data: lastA } = await db.from("bot_messages").select("created_at").eq("chat_id", chatId).eq("role", "assistant").order("id", { ascending: false }).limit(1);
    const fresh = !lastA?.length || Date.now() - new Date(lastA[0].created_at).getTime() > 12 * 3600_000;
    if (fresh && !/yordamchi|ёрдамчи|помощник/i.test(r.answer)) {
      const lines = r.answer.split("\n");
      const greets = /^(assalomu|va alaykum|ассалому|ва алайкум|здравствуйте|добрый)/i.test(lines[0]);
      r.answer = greets ? [lines[0], INTRO[r.lang] ?? INTRO.uz, ...lines.slice(1)].join("\n") : `${INTRO[r.lang] ?? INTRO.uz}\n${r.answer}`;
    }
    const link = await orderLink(r.order, r.lang);
    if (link) r.answer = `${r.answer}\n\n${link}`;
    await tg("sendMessage", { chat_id: chatId, text: `${r.answer}\n\n${await tagFor(chatId, r.lang)}`, ...via });
    await db.from("bot_messages").insert({ chat_id: chatId, role: "assistant", content: r.answer });
  }
  if (r.wantsLocation || r.wantsLocationDm) await sendShopLocation(chatId, connId);
  if (r.handoff && ownerChat) {
    const who = name + (m.from?.username ? ` (@${m.from.username})` : "");
    await notifyOwner(ownerChat, who, r.handoff, describe(m), m.from?.username ? `https://t.me/${m.from.username}` : undefined);
  }
}

async function onBusinessMessage(m: any) {
  if (m.sender_business_bot) return; // our own reply echoing back
  const chatId = m.chat.id;
  const conn = await getConn(m.business_connection_id);
  if (!conn) return;

  if (m.from?.id === conn.owner_id) {
    // Owner replied manually: remember it, AI stays quiet in this chat for a while.
    await db.from("bot_messages").insert({ chat_id: chatId, role: "assistant", content: describe(m) });
    await db.from("bot_chats").upsert({
      chat_id: chatId,
      paused_until: new Date(Date.now() + TAKEOVER_MINUTES * 60_000).toISOString(),
      owner_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    return;
  }
  if (!conn.is_enabled || !conn.can_reply) return;
  await handleCustomer(m, conn.conn_id, conn.owner_chat);
}

// ------------------------------------------------------------ channel discussion group
let botUsername = "";
async function getBotUsername() {
  if (!botUsername) botUsername = (await tg("getMe", {})).result?.username ?? "";
  return botUsername;
}

async function sendLocationDm(userId: number): Promise<boolean> {
  const raw = await getSetting("shop_location");
  if (!raw) return false;
  const loc = JSON.parse(raw);
  const address = await getSetting("address_text");
  const r = await tg("sendLocation", { chat_id: userId, latitude: loc.latitude, longitude: loc.longitude });
  if (!r.ok) return false;
  await tg("sendMessage", {
    chat_id: userId,
    text: `📍 noutgo manzili${address ? `: ${address}` : ""}\nKelishdan oldin qo'ng'iroq qilib qo'ying: +998 20 036 20 03\nSavollar bo'lsa shu yerga yoki @noutgo ga yozing 😊`,
  });
  return true;
}

async function onGroupMessage(m: any) {
  console.log("group message", JSON.stringify({ chat: m.chat?.id, from: m.from?.id, sender_chat: m.sender_chat?.id, auto: !!m.is_automatic_forward, hasText: !!(m.text ?? m.caption) }));
  if (m.is_automatic_forward || m.sender_chat || m.from?.is_bot) return; // channel posts, anonymous admins, bots
  const text = m.text ?? m.caption;
  if (!text || text.startsWith("/")) return;
  const owner = await anyOwner();
  if (owner && m.from?.id === owner.owner_id) return; // the admin writing himself
  if ((await getSetting("ai_enabled", "1")) !== "1") return;

  const post = m.reply_to_message?.text ?? m.reply_to_message?.caption ?? "";
  const content = (post ? `POST: ${post.slice(0, 1500)}\n\n` : "") + `COMMENT from ${m.from?.first_name ?? "user"}: ${text}`;
  const r = parseAnswer(await askClaude(m.chat.id, [{ role: "user", content }], true));
  console.log("group answer", JSON.stringify({ noReply: r.answer === "NO_REPLY", handoff: r.handoff, loc: r.wantsLocationDm }));

  let extra = "";
  let button: any = undefined;
  if (r.wantsLocationDm) {
    const ok = await sendLocationDm(m.from.id);
    if (!ok) {
      // The bot can only write first to people who started it — give them a one-tap button
      const u = await getBotUsername();
      extra = r.lang === "ru" ? "Нажмите кнопку ниже — бот сразу пришлёт локацию 👇" : "Pastdagi tugmani bosing — bot lokatsiyani darhol yuboradi 👇";
      button = { inline_keyboard: [[{ text: "📍 Lokatsiya / Локация", url: `https://t.me/${u}?start=location` }]] };
    }
  }
  if (r.answer && r.answer !== "NO_REPLY") {
    await tg("sendMessage", {
      chat_id: m.chat.id,
      text: `${r.answer}${extra ? "\n" + extra : ""}${(await orderLink(r.order, r.lang)) ? "\n\n" + (await orderLink(r.order, r.lang)) : ""}\n\n${await footerFor(r.lang)}`,
      reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
      reply_markup: button,
    });
  }
  if (r.handoff && owner) {
    const who = (m.from?.first_name ?? "") + (m.from?.username ? ` (@${m.from.username})` : "") + " — in channel comments";
    const url = m.chat.username ? `https://t.me/${m.chat.username}/${m.message_id}` : undefined;
    await notifyOwner(owner.owner_chat, who, r.handoff, text, url);
  }
}

async function sendShopLocation(chatId: number, connId: string | null) {
  const raw = await getSetting("shop_location");
  if (!raw) return;
  const loc = JSON.parse(raw);
  if (loc.title) {
    await tg("sendVenue", {
      chat_id: chatId, ...(connId ? { business_connection_id: connId } : {}),
      latitude: loc.latitude, longitude: loc.longitude, title: loc.title, address: loc.address ?? "",
    });
  } else {
    await tg("sendLocation", { chat_id: chatId, ...(connId ? { business_connection_id: connId } : {}), latitude: loc.latitude, longitude: loc.longitude });
  }
}

async function onBusinessConnection(c: any) {
  const row = connRow(c);
  await db.from("bot_owners").upsert(row);
  const state = row.is_enabled ? "connected ✅" : "disconnected ❌";
  await tg("sendMessage", {
    chat_id: row.owner_chat,
    text: `AI admin ${state}.\nReply permission: ${row.can_reply ? "yes" : "NO — turn on “Reply to messages” in Telegram Business → Chatbots"}`,
  });
}

// ------------------------------------------------------------ owner control panel (private chat with the bot)
async function onPrivateMessage(m: any) {
  const text: string = m.text ?? "";
  const reply = (t: string) => tg("sendMessage", { chat_id: m.chat.id, text: t });
  const [cmd] = text.split(/\s+/);
  const arg = text.slice(cmd.length).trim();

  const owner = await isOwner(m.from.id);
  if (cmd === "/start" && arg === "location") {
    if (!(await sendLocationDm(m.from.id))) await reply("Lokatsiya hozircha kiritilmagan, @noutgo ga yozing 🙏");
    return;
  }
  if (!owner) {
    if (cmd.startsWith("/") && cmd !== "/start") {
      return reply(`⚠️ Bu buyruqlar faqat admin uchun. (Your ID ${m.from.id} is not the connected business account.)`);
    }
    if (cmd === "/start") {
      return reply("Assalomu alaykum! Men noutgo yordamchisiman 😊\nNoutbuklar, narxlar, batareya, dostavka — xohlagan savolingizni yozing.\nKanal: @noutgo_uz · Sayt: noutgo.uz · Admin: @noutgo");
    }
    const o = await anyOwner();
    return handleCustomer(m, null, o?.owner_chat ?? null);
  }
  if (cmd === "/start") {
    return reply(
      "noutgo AI admin 🤖\n\nConnect me: Telegram Settings → Telegram Business → Chatbots → add this bot, turn on “Reply to messages”.\n\n" +
        "Owner commands:\n/on — AI answers customers\n/off — AI stops answering\n/status — current state\n" +
        "/info — show shop info the AI uses\n/info <text> — replace shop info\n📍 Send a location — set the pin the AI sends to customers\n/location — show the saved pin\n/address <text> — set address\n/emergency <number> — set emergency phone",
    );
  }
  if (m.location || m.venue) {
    const v = m.venue;
    const loc = v
      ? { latitude: v.location.latitude, longitude: v.location.longitude, title: v.title, address: v.address }
      : { latitude: m.location.latitude, longitude: m.location.longitude };
    await setSetting("shop_location", JSON.stringify(loc));
    return reply("📍 Shop location saved. The AI will send this pin to customers who ask where you are.");
  }
  if (cmd === "/location") {
    const raw = await getSetting("shop_location");
    if (!raw) return reply("No location saved yet — send me your shop location (📎 → Location).");
    const loc = JSON.parse(raw);
    return tg("sendLocation", { chat_id: m.chat.id, latitude: loc.latitude, longitude: loc.longitude });
  }
  if (cmd === "/address") {
    if (!arg) return reply(`Current address: ${(await getSetting("address_text")) || "(not set)"}\nTo set: /address <full address and landmark>`);
    await setSetting("address_text", arg);
    return reply("✅ Address saved.");
  }
  if (cmd === "/emergency") {
    if (!arg) return reply(`Current emergency number: ${(await getSetting("emergency_phone")) || "(not set)"}\nTo set: /emergency <phone number>`);
    await setSetting("emergency_phone", arg);
    return reply("✅ Emergency number saved. The AI gives it only if a customer has arrived and can't reach you, or says nobody answers the main number.");
  }
  if (cmd === "/on") { await setSetting("ai_enabled", "1"); return reply("✅ AI is ON"); }
  if (cmd === "/off") { await setSetting("ai_enabled", "0"); return reply("⏸ AI is OFF — customers won't get automatic replies"); }
  if (cmd === "/info") {
    if (arg) { await setSetting("business_info", arg); return reply("✅ Shop info updated. The AI uses it from the next message."); }
    return reply((await getSetting("business_info")) || "(empty) — send /info followed by your shop info");
  }
  if (cmd === "/status") {
    const products = await productList();
    const { count } = await db.from("bot_chats").select("*", { count: "exact", head: true });
    const { count: paused } = await db.from("bot_chats").select("*", { count: "exact", head: true })
      .gt("paused_until", new Date().toISOString());
    return reply(
      `AI: ${(await getSetting("ai_enabled", "1")) === "1" ? "ON ✅" : "OFF ⏸"}\nProvider: ${await getSetting("ai_provider", "claude")} (${(await getSetting("ai_provider", "claude")) === "gemini" ? await getSetting("gemini_model", "gemini-3.1-flash-lite") : MODEL})\nGemini key: ${GEMINI_API_KEY ? "yes" : "no"} · Claude key: ${ANTHROPIC_API_KEY ? "yes" : "no"}\n` +
        `Products: ${products ? products.split("\n").length : 0}\nCustomer chats: ${count ?? 0}\nChats you took over: ${paused ?? 0}\n` +
        `Location pin: ${(await getSetting("shop_location")) ? "saved ✅" : "not set"}\nAddress: ${(await getSetting("address_text")) || "not set"}\n` +
        `Emergency number: ${(await getSetting("emergency_phone")) || "not set"}`,
    );
  }
  return reply(
    "I didn't understand that. Commands:\n📍 send a Location (📎 → Location) — shop pin\n/address <text> — address\n/emergency <number> — emergency phone\n" +
      "/info — shop info\n/status — check everything\n/on, /off — AI replies",
  );
}

// ------------------------------------------------------------ HTTP entry
addEventListener("unhandledrejection", (ev: any) => { console.error("unhandled", ev.reason); ev.preventDefault(); });

Deno.serve(async (req) => {
  if (!BOT_TOKEN || (!ANTHROPIC_API_KEY && !GEMINI_API_KEY)) return new Response("Missing TELEGRAM_BOT_TOKEN or an AI key (GEMINI_API_KEY / ANTHROPIC_API_KEY)", { status: 500 });
  const url = new URL(req.url);
  const secret = await webhookSecret();

  // One-time setup: open  .../functions/v1/telegram-bot?setup=1  in a browser.
  // Security: the webhook is owned by noutgo-hub, which forwards updates here. This public setup link used to
  // re-point the webhook without any password, which would cut off the shop and channel automation. Disabled.
  if (req.method === "GET" && url.searchParams.get("setup")) return new Response("disabled — webhook is managed by noutgo-hub", { status: 410 });
  if (false) {
    const r = await tg("setWebhook", {
      url: FUNCTION_URL,
      secret_token: secret,
      allowed_updates: ["message", "business_message", "business_connection"],
      drop_pending_updates: true,
    });
    await tg("setMyCommands", {
      commands: [
        { command: "status", description: "AI status" },
        { command: "on", description: "Turn AI replies on" },
        { command: "off", description: "Turn AI replies off" },
        { command: "info", description: "Show / update shop info" },
        { command: "address", description: "Set address text" },
        { command: "emergency", description: "Set emergency phone" },
        { command: "location", description: "Show saved location pin" },
      ],
    });
    const me = await tg("getMe", {});
    return new Response(
      r.ok ? `✅ Webhook set for @${me.result?.username}. Now open the bot in Telegram and press Start.` : `❌ ${r.description}`,
      { headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  }

  if (req.method !== "POST") return new Response("ok");
  if (req.headers.get("x-telegram-bot-api-secret-token") !== secret) return new Response("forbidden", { status: 403 });

  const update = await req.json();
  console.log("update", Object.keys(update).filter((k) => k !== "update_id").join(","), update.message?.chat?.type ?? "");
  const task = (async () => {
    try {
      if (update.business_message) await onBusinessMessage(update.business_message);
      else if (update.business_connection) await onBusinessConnection(update.business_connection);
      else if (update.message?.chat?.type === "private") await onPrivateMessage(update.message);
      else if (["group", "supergroup"].includes(update.message?.chat?.type)) await onGroupMessage(update.message);    } catch (e) {
      console.error("handler error", e);
    }
  })();
  EdgeRuntime.waitUntil(task);
  return new Response("ok"); // answer Telegram immediately; work continues in background
});
