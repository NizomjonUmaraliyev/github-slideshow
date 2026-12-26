// An agreed price ("deal") is held for 2 hours, as the bot and the Mini App tell the customer ("Narx 2 soat saqlanadi").
// It lives in customers.session: deals[sku] = price, deal_at[sku] = when it was agreed (ms). Every write goes through
// setDeal and every read through liveDeals, so an old deal can no longer lower the price of a new order.
export const DEAL_HOURS = 2;

export function setDeal(s: any, sku: string, price: number, now = Date.now()) {
  s.deals = s.deals ?? {};
  s.deal_at = s.deal_at ?? {};
  s.deals[sku] = price;
  s.deal_at[sku] = now;
}

export function liveDeals(s: any, now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [sku, price] of Object.entries(s?.deals ?? {})) {
    const at = Number(s?.deal_at?.[sku]);
    if (at && now - at < DEAL_HOURS * 3600e3) out[sku] = Number(price);
  }
  return out;
}
