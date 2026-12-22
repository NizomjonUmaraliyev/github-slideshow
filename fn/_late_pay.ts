// A customer who pays a few minutes after the 2-hour hold lapsed must not be turned away: for 24 hours after
// expiry the receipt is still accepted, as long as the laptop is still free. The order goes back to "checking"
// and the owner confirms the money as usual. The unique index one_active_order_per_product makes the claim safe:
// if someone else has an active order for the laptop, the update fails and the receipt is refused.
export const LATE_PAY_HOURS = 24;

// Pure check on the order row alone (also used by the Mini App and the order lists to show the button).
export function latePayable(o: any, now = Date.now()): boolean {
  return !!o && o.state === "expired" && o.pay_mode !== "on_pickup" && !(Number(o.paid_uzs ?? 0) > 0)
    && !!o.updated_at && now - new Date(o.updated_at).getTime() < LATE_PAY_HOURS * 3600e3;
}

// Re-activates an expired order for its receipt. Returns false when the laptop is gone or taken by another order.
export async function claimLate(db: any, o: any): Promise<boolean> {
  if (!latePayable(o)) return false;
  const { data: p } = await db.from("products").select("status").eq("id", o.product_id).maybeSingle();
  if (p?.status !== "available") return false;
  const { data, error } = await db.from("orders").update({ state: "checking", updated_at: new Date().toISOString() })
    .eq("id", o.id).eq("state", "expired").select("id");
  return !error && (data?.length ?? 0) === 1;
}
