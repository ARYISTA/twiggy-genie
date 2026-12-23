import type { Problem } from "@twiggy/contracts";

/** Totals above this need a second confirmation, whatever the user's budget is. */
export const ADDITIONAL_CONFIRMATION_ABOVE = 2000;
export const needsAdditionalConfirmation = (total: number) => total > ADDITIONAL_CONFIRMATION_ABOVE;

export type PricedLine = { dishId: string; name: string; quantity: number; priceRupees: number };
type MenuDish = { id: string; name: string; priceRupees: number; rating: number };

/** Whole rupees. The dataset has no fees or taxes, so none are added. */
export const totalOf = (lines: readonly PricedLine[]) =>
  lines.reduce((sum, l) => sum + l.priceRupees * l.quantity, 0);

/** Single changes to the cart that bring it within the limit. `menu` must hold only dishes the user may eat. */
export function budgetAlternatives(lines: readonly PricedLine[], menu: readonly MenuDish[], limit: number) {
  const total = totalOf(lines);
  const inCart = new Set(lines.map((l) => l.dishId));
  const quantities = [];
  const swaps = [];
  for (const line of lines) {
    const left = limit - (total - line.priceRupees * line.quantity);
    const quantity = Math.floor(left / line.priceRupees);
    if (quantity >= 1) quantities.push({ dish_id: line.dishId, name: line.name, quantity });
    const cheaper = menu
      .filter((d) => !inCart.has(d.id) && d.priceRupees * line.quantity <= left)
      .sort((a, b) => b.rating - a.rating || a.priceRupees - b.priceRupees || a.id.localeCompare(b.id));
    for (const d of cheaper.slice(0, 3)) {
      swaps.push({ replace_dish_id: line.dishId, dish_id: d.id, name: d.name, price: d.priceRupees });
    }
  }
  return { quantities, swaps };
}

/** Checks the total against the profile budget and an optional, tighter limit for this request. */
export function budgetProblem(
  lines: readonly PricedLine[],
  menu: readonly MenuDish[],
  budget: number | null,
  requestLimit?: number,
): Problem | null {
  const fromRequest = requestLimit !== undefined && (budget === null || requestLimit < budget);
  const limit = fromRequest ? requestLimit : budget;
  const total = totalOf(lines);
  if (limit === null || total <= limit) return null;
  return {
    code: "OVER_BUDGET",
    message: `The total is ₹${total}, which is ₹${total - limit} over the ₹${limit} ${fromRequest ? "limit for this order" : "budget in your profile"}.`,
    details: {
      total,
      limit,
      limit_source: fromRequest ? "request" : "profile",
      over_by: total - limit,
      needs_additional_confirmation: needsAdditionalConfirmation(total),
      alternatives: budgetAlternatives(lines, menu, limit),
    },
  };
}
