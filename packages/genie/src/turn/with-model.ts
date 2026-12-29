import { claimsEmptyCart } from "../claims.ts";
import { compact } from "../compact.ts";
import { wantsToSwap } from "../language.ts";
import { fitRequest } from "../llm/tokens.ts";
import {
  isUnusable,
  LlmError,
  type LlmEvent,
  type LlmProvider,
  type LlmRequest,
  type ToolCall,
} from "../llm/types.ts";
import { systemPrompt } from "../prompt.ts";
import { LANGUAGE_NOTES, LINES } from "../replies.ts";
import type { ToolOutcome } from "../tools.ts";
import { cartEditor } from "./cart-editor.ts";
import type { Parts } from "./endings.ts";
import { type Args, CODE_ONLY, isObject, refuse, storable, without } from "./helpers.ts";
import { isLookup, modelTools } from "./model-tools.ts";
import type { NamedRestaurant } from "./named-restaurant.ts";
import type { TurnResult } from "./types.ts";

/** Lets the model look things up and change the cart, step by step, until it answers or the user has to. */
export async function answerWithModel(parts: Parts, named: NamedRestaurant): Promise<TurnResult> {
  const { c, log, checks, end } = parts;
  const { turn, lang, limits, state, lookups, messages, calls, recentlyAsked } = c;
  const { cartNow, explained, truthful } = checks;
  const { askToCancel, askToReplace, awaitYes, finish, showCart } = end;
  const cart = cartEditor(c, log, named);
  const model = modelTools(c, log, cart);
  const signal = AbortSignal.timeout(limits.turnTimeoutMs);
  const gaveUp: NonNullable<LlmRequest["gaveUp"]> = new Map();

  async function nextAnswer() {
    const system = systemPrompt(turn.profile, state, [
      ...(LANGUAGE_NOTES[lang] ? [LANGUAGE_NOTES[lang]] : []),
      ...named.notes,
      ...(lookups.closed
        ? ["No more lookups in this message. Act on what you found, or tell the user why it is not possible."]
        : []),
    ]);
    const tools = lookups.closed ? model.offered.filter((t) => !isLookup(t)) : model.offered;
    const { messages: fitting } = fitRequest({
      system,
      tools,
      history: turn.history,
      current: messages,
      ...(turn.summary && { summary: turn.summary }),
      maxInputTokens: limits.maxInputTokens,
    });
    const answer = await askModel(turn.provider, {
      system,
      messages: fitting,
      tools,
      maxOutputTokens: limits.maxOutputTokens,
      signal,
      gaveUp,
    });
    const before = calls.at(-1)?.provider;
    if (before && before !== answer.report.provider) cart.modelSwitched();
    calls.push(answer.report);
    // The router has asked the other provider by then. This holds for a provider without a router.
    if (isUnusable(answer)) {
      throw new LlmError(
        answer.report.provider,
        "bad_response",
        `The model gave no usable answer (${answer.stop}).`,
      );
    }
    return storable(answer.message);
  }

  /** The model has said its last words. What still waits in the cart is done now. */
  async function lastWords(text: string): Promise<TurnResult> {
    if (cart.swapped) return showCart(await truthful(text));
    if (cart.leaving && recentlyAsked.some(wantsToSwap)) {
      return finish("replied", `${await truthful(text)}\n\nYour cart has not changed.`);
    }
    const removed = cart.leaving && (await log.call("add_to_cart", cart.leaving));
    const empty = removed?.ok && !removed.result.items.length;
    const note = lookups.farNote(text);
    const reply = await truthful(text);
    const more = [
      ...(note ? [note] : []),
      ...(empty && !claimsEmptyCart(reply) ? ["Your cart is now empty."] : []),
      ...(removed && !removed.ok ? ["I could not remove the dish.", await cartNow(false)] : []),
    ];
    return finish("replied", [reply, ...more.filter((m) => !reply.includes(m))].join("\n\n"));
  }

  /** Runs the tools of one answer. Returns the end of the turn when the user has to answer first. */
  async function runTools(toolCalls: ToolCall[], text: string): Promise<TurnResult | null> {
    let replace: { args: Args; details: unknown } | null = null;
    for (const call of toolCalls) {
      // Nothing may change the cart between a preview or question and the user's answer.
      const outcome: ToolOutcome =
        model.preview || replace || model.cancelling
          ? refuse(`Not run: the user is looking at the ${model.preview ? "preview" : "question"}.`)
          : await model.run(call);
      if (!outcome.ok && outcome.error.code === "CART_HAS_OTHER_RESTAURANT") {
        replace = { args: without(cart.sentToCart, CODE_ONLY), details: outcome.error.details };
      }
      if (outcome.ok && call.name === "add_to_cart" && isObject(call.arguments)) {
        cart.wasAdded(call.arguments.dish_id);
      }
      messages.push({
        role: "tool",
        callId: call.id,
        name: call.name,
        isError: !outcome.ok,
        result: !outcome.ok
          ? outcome.error
          : call.name === "preview_order"
            ? { shown_to_user: true, total: model.preview!.total }
            : compact(call.name, outcome.result),
      });
    }
    if (model.preview) return awaitYes(model.preview, false, text.trim() && (await truthful(text)));
    // The model's own words are left out: only code may describe what the user agrees to.
    if (replace) return askToReplace(replace.args, replace.details);
    return model.cancelling && askToCancel(model.cancelling);
  }

  try {
    for (let step = 0; step < limits.maxSteps; step++) {
      const message = await nextAnswer();
      // It still wants to search after being stopped, so code answers instead.
      if (lookups.closed && message.toolCalls.some(isLookup)) {
        return cart.swapped ? await showCart("") : finish("replied", explained());
      }
      messages.push(message);
      if (!message.toolCalls.length) return await lastWords(message.text);
      const ended = await runTools(message.toolCalls, message.text);
      if (ended) return ended;
    }
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    // The provider's own message can repeat what the user wrote, so only the kind is logged.
    console.warn(`Genie could not answer: ${error.provider} ${error.kind}.`);
    // The user must know what was already done, or sending the message again would do it twice.
    const changed = log.did("added") || log.did("removed");
    const inCart = changed ? `\n\n${await cartNow(true)}` : "";
    return finish("model_failed", LINES.modelFailed[lang] + inCart, { failure: error });
  }
  return cart.swapped ? showCart("") : finish("step_limit", explained());
}

async function askModel(
  provider: LlmProvider,
  request: Parameters<LlmProvider["stream"]>[0],
): Promise<Extract<LlmEvent, { type: "finish" }>> {
  for await (const event of provider.stream(request)) {
    // Text is not streamed to the user, because its claims must be checked first.
    if (event.type === "finish") return event;
  }
  throw new LlmError(provider.name, "bad_response", "The answer ended without a result.");
}
