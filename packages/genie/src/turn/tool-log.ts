import type { GenieEvent, TraceEntry } from "@twiggy/contracts";
import { withoutConfirmationIds } from "../compact.ts";
import type { ToolName, ToolOutcome, ToolResults, ToolSession } from "../tools.ts";
import { type Args, isObject } from "./helpers.ts";

/** Runs tools, shows each step to the user, and remembers what was really done in this message. */
export function toolLog(tools: ToolSession, emit: (event: GenieEvent) => void) {
  const trace: TraceEntry[] = [];
  const record = (tool: string, shown: unknown, outcome: ToolOutcome) => {
    const result = outcome.ok ? withoutConfirmationIds(outcome.result) : { error: outcome.error };
    const entry = { tool, ok: outcome.ok, result, ms: outcome.ms };
    trace.push({ ...entry, arguments: shown });
    emit({ type: "tool_result", ...entry });
  };
  const call = async <N extends ToolName>(tool: N, args: Args): Promise<ToolOutcome<ToolResults[N]>> => {
    const shown = withoutConfirmationIds(args);
    emit({ type: "tool_call", tool, arguments: shown });
    const outcome = await tools.call(tool, args);
    record(tool, shown, outcome);
    return outcome;
  };
  /** Whether a tool really did this in this message. A removal that still waits does not count. */
  const did = (what: "added" | "removed") =>
    trace.some((t) => {
      if (!t.ok) return false;
      if (t.tool === "clear_cart") return what === "removed";
      if (t.tool !== "add_to_cart" || (isObject(t.result) && "will_be_removed" in t.result)) return false;
      const args = t.arguments as Args;
      return what === "added" ? args.quantity !== 0 : args.quantity === 0 || "replaces_dish_id" in args;
    });

  return { trace, call, record, did, emit };
}
export type ToolLog = ReturnType<typeof toolLog>;
