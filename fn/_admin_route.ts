// Routes admin notifications into the owner's control group (a forum supergroup with topics)
// once it is bound with /bind. Until then everything still goes to the owner's private chat.
// bot_settings.admin_group = {"id": -100…, "topics": {"orders": 12, "chat": 13, "bonus": 14, "stock": 15, "errors": 16}}
import { AsyncLocalStorage } from "node:async_hooks";

export const ADMIN = 7420108945;
// dry: when set (self-test simulation), Bot API calls are recorded here instead of being sent.
export type Ctx = { chat?: number; thread?: number; dry?: { method: string; body: unknown }[] };
export const ctx = new AsyncLocalStorage<Ctx>();

// Topic order = how the owner reads them: money first, then people, then the shop's own housekeeping.
// Keys stay stable (existing threads keep their ids); names are re-applied by /topics (ensureTopics).
export const TOPICS: [key: string, name: string, color: number][] = [
  ["orders", "🧾 Buyurtma va to'lov", 0x6FB9F0],
  ["offers", "🤝 Narx takliflari", 0xFFD67E],
  ["chat", "💬 Mijoz savollari", 0xFFD67E],
  ["bonus", "🎁 Bonus va do'stlar", 0x8EEE98],
  ["stock", "📦 Ombor va kanal", 0xCB86DB],
  ["reports", "📊 Hisobotlar", 0x6FB9F0],
  ["errors", "⚠️ Xatolar", 0xFF93B2],
];
// When a newer topic is missing (group bound before it existed), its messages fall back here.
const FALLBACK: Record<string, string> = { offers: "chat", reports: "stock" };

export function topicFor(method: string, body: Record<string, unknown>) {
  const t = String(body.text ?? body.caption ?? "");
  if (/xato|error|⚠️ Tizim|⚠️ Xatolar|kirdi va chiqarib/i.test(t)) return "errors";
  if (/Narx taklifi|Qarshi taklif|Taklif qabul qilindi|taklifni rad/i.test(t)) return "offers";
  if (/Mijozdan savol|Mijoz fikri|Customer needs you|⭐ Baho/.test(t) || method === "copyMessage") return "chat";
  if (/keshbek|Keshbek|💰|Yangi taklif|Taklif bo'yicha|Taklif mukofoti|sovg'a|Bonus/.test(t)) return "bonus";
  if (/Kunlik hisobot|Haftalik hisobot|hisobot/i.test(t)) return "reports";
  if (/sinxron|Sotildi|sotildi|ombor|Ombor|kanal jadval|Logo|narx yangilandi/i.test(t)) return "stock";
  return "orders";
}

/** Thread id for a topic key, falling back to an older topic when the newer one doesn't exist yet. */
export function threadFor(g: { topics: Record<string, number> }, key: string): number | undefined {
  return g.topics[key] ?? (FALLBACK[key] ? g.topics[FALLBACK[key]] : undefined);
}

type Group = { id: number; topics: Record<string, number> } | null;
let cache: Group | undefined, cachedAt = 0;
export function forget() { cache = undefined; }
export async function adminGroup(get: (k: string) => Promise<string>): Promise<Group> {
  if (cache !== undefined && Date.now() - cachedAt < 60_000) return cache;
  try { const v = await get("admin_group"); cache = v ? JSON.parse(v) : null; } catch { cache = null; }
  cachedAt = Date.now();
  return cache;
}

const ROUTED = new Set(["sendMessage", "sendPhoto", "sendDocument", "copyMessage", "forwardMessage", "sendSticker", "sendMediaGroup", "sendRichMessage"]);

// Rewrites a Bot API call in place: owner-chat notifications go to the matching topic; replies inside
// the control group stay in the topic the command came from.
export async function route(method: string, body: Record<string, unknown>, get: (k: string) => Promise<string>) {
  if (!ROUTED.has(method)) return body;
  const out = await target(method, body, get);
  // Telegram allows message effects only in private chats; a group rejects the whole message.
  if (Number(out.chat_id) < 0 && "message_effect_id" in out) {
    const { message_effect_id: _, ...rest } = out;
    return rest;
  }
  return out;
}

async function target(method: string, body: Record<string, unknown>, get: (k: string) => Promise<string>) {
  const c = ctx.getStore();
  if (Number(body.chat_id) === ADMIN && c?.chat !== ADMIN) {
    const g = await adminGroup(get);
    if (g) return { ...body, chat_id: g.id, message_thread_id: threadFor(g, topicFor(method, body)) };
  } else if (c?.chat && Number(body.chat_id) === c.chat && c.thread && body.message_thread_id == null) {
    return { ...body, message_thread_id: c.thread };
  }
  return body;
}
