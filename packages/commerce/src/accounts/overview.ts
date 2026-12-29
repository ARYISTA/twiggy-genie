import type { Account } from "@twiggy/contracts";
import type { Commerce } from "../context.ts";
import { listOrders } from "../orders/orders.ts";
import { getProfile } from "./accounts.ts";

/** The user's addresses, limits and most recent orders in one answer. */
export async function getAccount(ctx: Commerce, userId: string): Promise<Account> {
  const { email: _, addresses, ...limits } = await getProfile(ctx, userId);
  const orders = await listOrders(ctx, userId);
  return {
    ...limits,
    addresses: addresses.map(({ id, label, line, city, is_default }) => ({
      id,
      label,
      line,
      city,
      is_default,
    })),
    recent_orders: orders.map((o) => ({
      order_id: o.order_id,
      status: o.status,
      restaurant: o.restaurant.name,
      items: o.items.map(({ name, quantity }) => ({ name, quantity })),
      total: o.total,
      placed_at: o.placed_at,
      can_cancel: o.can_cancel,
    })),
  };
}
