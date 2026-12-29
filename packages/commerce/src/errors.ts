import type { ErrorCode, Problem } from "@twiggy/contracts";

/** An expected failure with a stable code. REST and MCP both report it as is. */
export class CommerceError extends Error {
  override name = "CommerceError";
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** Fails with the first problem and lists all of them, so a caller can explain everything at once. */
export function throwIfProblems(problems: Problem[]) {
  const [first] = problems;
  if (first) throw new CommerceError(first.code, first.message, { ...first.details, problems });
}

/** A mistake in the setup. Its message says what to do, so nobody needs a stack trace. */
export class SetupError extends Error {
  override name = "SetupError";
}
