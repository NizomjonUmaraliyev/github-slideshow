// Routes admin notifications into the owner's control group (a forum supergroup with topics)
// once it is bound with /bind. Until then everything still goes to the owner's private chat.
// bot_settings.admin_group = {"id": -100…, "topics": {"orders": 12, "chat": 13, "bonus": 14, "stock": 15, "errors": 16}}
import { AsyncLocalStorage } from "node:async_hooks";

export const ADMIN = 7420108945;
// dry: when set (self-test simulation), Bot API calls are recorded here instead of being sent.
export type Ctx = { chat?: number; thread?: number; dry?: { method: string; body: unknown }[] };
export const ctx = new AsyncLocalStorage<Ctx>();

export const TOPICS: [key: string, name: string, color: number][] = [
  ["orders", "🧾 Buyurtmalar", 0x6FB9F0],
  ["chat", "💬 Mijozlar", 0xFFD67E],
  ["bonus", "💰 Keshbek va taklif", 0x8EEE98],
  ["stock", "📦 Ombor va sinxron", 0xCB86DB],
  ["errors", "⚠️ Xatolar", 0xFF93B2],
];

type Group = { id: number; topics: Record<string, number> } | null;
let cache: Group | undefined, cachedAt = 0;
export function forget() { cache = undefined; }
export async function adminGroup(get: (k: string) => Promise<string>): Promise<Group> {
  if (cache !== undefined && Date.now() - cachedAt < 60_000) return cache;
  try { const v = await get("admin_group"); cache = v ? JSON.parse(v) : null; } catch { cache = null; }
  cachedAt = Date.now();
  return cache;
}

export function topicFor(method: string, body: Record<string, unknown>) {
  const t = String(body.text ?? body.caption ?? "");
  if (/xato|error|⚠️ Tizim/i.test(t)) return "errors";
  if (/Mijozdan savol|Mijoz fikri|Narx taklifi/.test(t) || method === "copyMessage") return "chat";
  if (/keshbek|Keshbek|💰|Yangi taklif|Taklif bo'yicha|Taklif mukofoti/.test(t)) return "bonus";
  if (/hisobot|sinxron|Sotildi|ombor|Ombor|kanal jadval/i.test(t)) return "stock";
  return "orders";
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
    if (g) return { ...body, chat_id: g.id, message_thread_id: g.topics[topicFor(method, body)] ?? undefined };
  } else if (c?.chat && Number(body.chat_id) === c.chat && c.thread && body.message_thread_id == null) {
    return { ...body, message_thread_id: c.thread };
  }
  return body;
}
