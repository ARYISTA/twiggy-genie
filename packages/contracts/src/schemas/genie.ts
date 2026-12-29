import { z } from "zod";
import { errorResponseSchema } from "../errors/index.ts";
import { textSchema } from "./text.ts";

export const genieMessageInputSchema = z.strictObject({ text: textSchema(1000) });
export const conversationCreatedSchema = z.object({ conversation_id: z.uuid() });

/** One tool call, as shown to the user. Confirmation ids are left out. */
export const traceEntrySchema = z.object({
  tool: z.string(),
  arguments: z.unknown(),
  ok: z.boolean(),
  result: z.unknown(),
  ms: z.number(),
});
export type TraceEntry = z.infer<typeof traceEntrySchema>;

export const conversationSchema = z.object({
  conversation_id: z.uuid(),
  /** True when the last reply showed a preview that a "yes" would confirm. */
  awaiting_confirmation: z.boolean(),
  /** True when the last reply asked whether to replace a cart from another restaurant. */
  awaiting_cart_replacement: z.boolean(),
  /** True when the last reply asked whether to cancel an order. */
  awaiting_cancellation: z.boolean(),
  /** The last message, when it has no stored answer: Genie is still working on it, or was interrupted. */
  pending_message: z.object({ text: z.string(), interrupted: z.boolean() }).nullable(),
  turns: z.array(z.object({ user: z.string(), reply: z.string(), trace: z.array(traceEntrySchema) })),
});

export const TURN_OUTCOMES = [
  "replied",
  /** The reply shows a preview. Only a clear yes in the next message places the order. */
  "awaiting_confirmation",
  /** The reply asks whether to replace the cart. A clear yes replaces it and shows a preview. It never orders. */
  "awaiting_cart_replacement",
  /** The reply names an order and asks whether to cancel it. Only a clear yes in the next message does. */
  "awaiting_cancellation",
  "order_placed",
  /** The order was refused, or its result is unknown. The reply says which. */
  "order_not_confirmed",
  /** The model could not be reached or gave no usable answer. */
  "model_failed",
  "step_limit",
] as const;

/** Server-sent events that answer one message. The last one is always `done` or `error`. */
export const genieEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), delta: z.string() }),
  /** Drop the text received since the last tool call: the model is answering again. */
  z.object({ type: z.literal("restart") }),
  z.object({ type: z.literal("tool_call"), tool: z.string(), arguments: z.unknown() }),
  z.object({ type: z.literal("tool_result"), ...traceEntrySchema.omit({ arguments: true }).shape }),
  z.object({
    type: z.literal("done"),
    outcome: z.enum(TURN_OUTCOMES),
    /** The complete reply. It replaces the streamed text. */
    reply: z.string(),
    usage: z.object({
      model_calls: z.number().int(),
      input_tokens: z.number().int(),
      output_tokens: z.number().int(),
      /** Which model provider answered. Missing when code answered alone. */
      provider: z.string().optional(),
      ms: z.number(),
    }),
  }),
  z.object({ type: z.literal("error"), ...errorResponseSchema.shape }),
]);
export type GenieEvent = z.infer<typeof genieEventSchema>;
