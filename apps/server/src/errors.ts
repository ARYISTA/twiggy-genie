import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { CommerceError } from "@twiggy/commerce";

/** Turns any failure into one with a stable code. REST and MCP both use it, so neither can leak internal details. */
export function toCommerceError(error: unknown): CommerceError {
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
