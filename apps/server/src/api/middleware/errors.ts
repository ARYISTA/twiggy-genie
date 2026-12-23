import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { CommerceError } from "@twiggy/commerce";
import type { ErrorCode } from "@twiggy/contracts";

const STATUS: Record<ErrorCode, 400 | 401 | 404 | 409 | 422 | 429 | 500> = {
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
};

function toCommerceError(error: unknown): CommerceError {
  if (error instanceof CommerceError) return error;
  if (error instanceof ZodError) {
    const issues = error.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
    return new CommerceError("VALIDATION_FAILED", "Some fields are not valid.", { issues });
  }
  if (error instanceof HTTPException && error.status < 500) {
    return new CommerceError("VALIDATION_FAILED", error.message || "The request is not valid.");
  }
  // Query errors list their parameters, which can be personal data, so only the database's own message is logged.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  console.error("Unexpected error:", cause instanceof Error ? cause.stack : cause);
  return new CommerceError("INTERNAL", "Something went wrong. Try again.");
}

export function handleError(error: unknown, c: Context) {
  const { code, message, details } = toCommerceError(error);
  if (code === "UNAUTHENTICATED") c.header("WWW-Authenticate", "Bearer");
  return c.json({ error: { code, message, ...(details && { details }) } }, STATUS[code]);
}
