// web-auth — sign in to noutgo.uz with Telegram. Called only through the noutgo.uz Worker (/api/auth/*),
// which keeps the session token in an HttpOnly cookie and never shows it to page scripts.
//
// Two ways in, both end in a web_sessions row tied to the customer's Telegram user id, so the site shows
// exactly what the bot and the Mini App show (same customers / orders / cashback rows):
//  • tg:    the browser gets a one-time link t.me/noutgo_robot?start=web_<code>; the bot asks "kirasizmi?",
//           the customer taps ✅, and the browser (polling with its own secret) receives a session.
//  • phone: the customer types a phone number; if it matches a Telegram-verified phone, the bot sends a
//           6-digit code to that customer's chat. The answer is the same whether or not the number matched.
//
// Only SHA-256 hashes of link codes, poll secrets, phone codes and session tokens are stored.
import { createClient } from "npm:@supabase/supabase-js@2";
import QRCode from "npm:qrcode@1.5.4";

const BOT = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT_LINK = "https://t.me/noutgo_robot";
const LOGIN_TTL = 10 * 60e3, CODE_TTL = 5 * 60e3, SESSION_DAYS = 60;

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const rand = (bytes: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const code6 = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0");
const json = (x: unknown, s = 200) => new Response(JSON.stringify(x), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const clip = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
async function tg(m: string, b: Record<string, unknown>) { const r = await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return r.json(); }
// true = allowed. A broken limiter fails open (same as shop-api), the code space and TTLs still hold.
async function allow(key: string, limit: number, windowS: number) { const { data, error } = await db.rpc("rl_hit", { p_key: key, p_limit: limit, p_window_s: windowS }); return !!error || data !== false; }
const tooMany = () => json({ error: "too_many" }, 429);

// "Chrome · Windows" from a user agent, for the confirmation message in the bot.
function device(ua: string) {
  const b = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /YaBrowser/.test(ua) ? "Yandex" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Brauzer";
  const o = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return o ? `${b} · ${o}` : b;
}

async function newSession(userId: number, ua: string, place: string) {
  const token = rand(32);
  const ins = await db.from("web_sessions").insert({ token_hash: await sha(token), user_id: userId, ua: ua.slice(0, 160), place, expires_at: new Date(Date.now() + SESSION_DAYS * 864e5).toISOString() });
  if (ins.error) throw ins.error;
  const { data: c } = await db.from("customers").select("first_name,username").eq("user_id", userId).maybeSingle();
  return { token, max_age: SESSION_DAYS * 86400, user: { first_name: c?.first_name ?? "", username: c?.username ?? null } };
}

async function start(b: any) {
  if (!(await allow(`web:start:${b.ip}`, 30, 3600)) || !(await allow("web:start:all", 600, 3600))) return tooMany();
  const code = rand(24), poll = rand(32);
  const link = `${BOT_LINK}?start=web_${code}`;
  const ins = await db.from("web_logins").insert({ kind: "tg", link_hash: await sha(code), poll_hash: await sha(poll), ua: b.ua, place: b.place, expires_at: new Date(Date.now() + LOGIN_TTL).toISOString() });
  if (ins.error) throw ins.error;
  let qr = "";
  try { qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0E0E0E", light: "#FFFFFF" } }); } catch (_) { /* the link still works without a QR */ }
  return json({ link, poll, qr, expires_in: LOGIN_TTL / 1000 });
}

// The browser asks whether its login was approved. Consuming the approval and creating the session is one
// conditional UPDATE, so a poll secret can be exchanged for a session once only.
async function poll(b: any) {
  const p = String(b.poll ?? "");
  if (p.length < 20 || !(await allow(`web:poll:${b.ip}`, 240, 600))) return json({ status: "pending" });
  const h = await sha(p);
  const { data: row } = await db.from("web_logins").select("status,expires_at").eq("poll_hash", h).eq("kind", "tg").maybeSingle();
  if (!row) return json({ status: "expired" });
  if (row.status === "denied") return json({ status: "denied" });
  if (row.status !== "approved") return json({ status: row.status === "pending" && Date.parse(row.expires_at) > Date.now() ? "pending" : "expired" });
  const { data: used } = await db.from("web_logins").update({ status: "used" }).eq("poll_hash", h).eq("status", "approved").gt("expires_at", new Date().toISOString()).select("user_id");
  if (!used?.length) return json({ status: "expired" });
  return json({ status: "ok", ...(await newSession(used[0].user_id, b.ua, b.place)) });
}

const digits = (s: unknown) => { let d = String(s ?? "").replace(/\D/g, ""); if (d.length === 9) d = "998" + d; return d; };
async function phone(b: any) {
  const d = digits(b.phone);
  if (!/^998\d{9}$/.test(d)) return json({ error: "phone" }, 400);
  if (!(await allow(`web:phone:${b.ip}`, 10, 3600)) || !(await allow(`web:phone:${d}`, 3, 600)) || !(await allow(`web:phoneday:${d}`, 10, 86400))) return tooMany();
  const poll = rand(32), code = code6();
  const { data: uid } = await db.rpc("web_user_by_phone", { p_digits: d });
  const ins = await db.from("web_logins").insert({ kind: "phone", poll_hash: await sha(poll), code_hash: uid ? await sha(poll + ":" + code) : null, user_id: uid ?? null, ua: b.ua, place: b.place, expires_at: new Date(Date.now() + CODE_TTL).toISOString() }).select("id").single();
  if (ins.error) throw ins.error;
  if (uid) {
    const where = [device(b.ua), b.place].filter(Boolean).join(" · ");
    const sent = await tg("sendMessage", { chat_id: uid, parse_mode: "HTML", protect_content: true,
      text: `🔐 <b>noutgo.uz saytiga kirish kodi:</b> <code>${code}</code>\n\n${where ? esc(where) + "\n" : ""}Kod 5 daqiqa amal qiladi. Uni hech kimga bermang — noutgo xodimlari ham so'ramaydi.`,
      reply_markup: { inline_keyboard: [[{ text: "❌ Men so'ramaganman", callback_data: `wl:no:${ins.data.id}`, style: "danger" }]] } });
    if (!sent.ok) await db.from("web_logins").update({ code_hash: null }).eq("id", ins.data.id); // blocked bot: behave like an unknown number
  }
  // Same answer for every number: the site never reveals whether a phone belongs to a customer.
  return json({ ok: true, poll, expires_in: CODE_TTL / 1000 });
}

async function verify(b: any) {
  const p = String(b.poll ?? ""), c = String(b.code ?? "").replace(/\D/g, "");
  if (p.length < 20 || c.length !== 6) return json({ error: "wrong" }, 400);
  if (!(await allow(`web:verify:${b.ip}`, 30, 600))) return tooMany();
  const { data, error } = await db.rpc("web_code_check", { p_poll: await sha(p), p_code: await sha(p + ":" + c) }).single();
  if (error) throw error;
  const r = data as { user_id: number | null; err: string | null };
  if (r.err || !r.user_id) return json({ error: r.err ?? "wrong" }, 400);
  return json({ status: "ok", ...(await newSession(r.user_id, b.ua, b.place)) });
}

async function sessionOf(token: string) {
  if (token.length < 20) return null;
  const { data } = await db.from("web_sessions").select("token_hash,user_id").eq("token_hash", await sha(token)).is("revoked_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  return data;
}
async function logout(token: string, all: boolean) {
  const s = await sessionOf(token);
  if (!s) return json({ ok: true });
  const q = db.from("web_sessions").update({ revoked_at: new Date().toISOString() }).is("revoked_at", null);
  await (all ? q.eq("user_id", s.user_id) : q.eq("token_hash", s.token_hash));
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const raw = await req.text();
  if (raw.length > 4000) return json({ error: "big" }, 413);
  let b: any; try { b = JSON.parse(raw); } catch { return json({ error: "json" }, 400); }
  // ip/place/ua come from the Worker (Cloudflare's view of the visitor). They only feed rate limits and the
  // text in the bot's confirmation message, never an access decision.
  b.ip = clip(b.ip, 64) || "?"; b.ua = clip(b.ua, 300); b.place = clip(b.place, 60);
  const token = req.headers.get("x-web-session") ?? "";
  try {
    switch (b.a) {
      case "start": return await start(b);
      case "poll": return await poll(b);
      case "phone": return await phone(b);
      case "verify": return await verify(b);
      case "logout": return await logout(token, false);
      case "logout_all": return await logout(token, true);
    }
    return json({ error: "unknown" }, 400);
  } catch (e) { console.error("web-auth", e); return json({ error: "server" }, 500); }
});
