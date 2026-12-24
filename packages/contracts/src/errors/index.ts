import { z } from "zod";

/** Reasons a cart or dish cannot be ordered. Several can apply at once. */
export const PROBLEM_CODES = [
  "CART_EMPTY",
  "RESTAURANT_CLOSED",
  "OUT_OF_DELIVERY_AREA",
  "DIET_BLOCKED",
  "ALLERGEN_BLOCKED",
  "ALLERGEN_UNVERIFIABLE",
  "OVER_BUDGET",
] as const;

export const ERROR_CODES = [
  ...PROBLEM_CODES,
  "VALIDATION_FAILED",
  "UNAUTHENTICATED",
  "RATE_LIMITED",
  "NOT_FOUND",
  "EMAIL_TAKEN",
  "ADDRESS_REQUIRED",
  "ADDRESS_OUTSIDE_CITY",
  "CART_HAS_OTHER_RESTAURANT",
  "QUANTITY_LIMIT",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CONFIRMATION_REPLACED",
  "CART_CHANGED",
  "PRICE_CHANGED",
  "ORDER_NOT_CANCELLABLE",
  "ORDER_FINISHED",
  "CONVERSATION_BUSY",
  "GENIE_UNAVAILABLE",
  "VOICE_UNAVAILABLE",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const problemSchema = z.object({
  code: z.enum(PROBLEM_CODES),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type Problem = z.infer<typeof problemSchema>;

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
