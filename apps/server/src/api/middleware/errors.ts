import type { Context } from "hono";
import type { ErrorCode } from "@twiggy/contracts";
import { toCommerceError } from "../../errors.ts";

const STATUS: Record<ErrorCode, 400 | 401 | 404 | 409 | 422 | 429 | 500 | 503> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  // The request is understood, but a rule refuses it.
  CART_EMPTY: 422,
  RESTAURANT_CLOSED: 422,
  OUT_OF_DELIVERY_AREA: 422,
  DIET_BLOCKED: 422,
  ALLERGEN_BLOCKED: 422,
  ALLERGEN_UNVERIFIABLE: 422,
  OVER_BUDGET: 422,
  QUANTITY_LIMIT: 422,
  ADDRESS_REQUIRED: 422,
  ADDRESS_OUTSIDE_CITY: 422,
  CONFIRMATION_INVALID: 422,
  // The request conflicts with something that has already changed.
  EMAIL_TAKEN: 409,
  CART_HAS_OTHER_RESTAURANT: 409,
  CONFIRMATION_EXPIRED: 409,
  CONFIRMATION_USED: 409,
  CONFIRMATION_REPLACED: 409,
  CART_CHANGED: 409,
  PRICE_CHANGED: 409,
  ORDER_NOT_CANCELLABLE: 409,
  ORDER_FINISHED: 409,
  CONVERSATION_BUSY: 409,
  GENIE_UNAVAILABLE: 503,
  VOICE_UNAVAILABLE: 503,
};

export function handleError(error: unknown, c: Context) {
  const { code, message, details } = toCommerceError(error);
  if (code === "UNAUTHENTICATED") c.header("WWW-Authenticate", "Bearer");
  return c.json({ error: { code, message, ...(details && { details }) } }, STATUS[code]);
}
