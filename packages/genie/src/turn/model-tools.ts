import type { Order, Preview } from "@twiggy/contracts";
import { withoutConfirmationIds } from "../compact.ts";
import { wantsToCancel } from "../language.ts";
import type { ToolCall } from "../llm/types.ts";
import type { ToolName, ToolOutcome } from "../tools.ts";
import type { CartEditor } from "./cart-editor.ts";
import type { TurnContext } from "./context.ts";
import { forModel, isObject, refuse } from "./helpers.ts";
import { limited } from "./limits.ts";
import type { ToolLog } from "./tool-log.ts";

/** An order needs the user's own yes, and the account holds street addresses. */
const NOT_FOR_MODEL = ["place_order", "get_account"];
const LOOKUP_TOOLS = ["search_restaurants", "get_menu"];
export const isLookup = (tool: { name: string }) => LOOKUP_TOOLS.includes(tool.name);

/** The tools as the model may use them. Code refuses what the user did not ask for. */
export function modelTools(c: TurnContext, log: ToolLog, cart: CartEditor) {
  const { turn, allergyUnclear, lookups, recentlyAsked } = c;
  const offered = turn.tools.definitions.filter((t) => !NOT_FOR_MODEL.includes(t.name)).map(forModel);
  /** The order that the model wants to cancel. The user must agree first. */
  let cancelling = null as Order | null;
  /** The preview that the user is about to see. */
  let preview = null as Preview | null;

  async function run(call: ToolCall): Promise<ToolOutcome> {
    const reject = (message: string) => {
      const outcome = refuse(message);
      log.record(call.name, withoutConfirmationIds(call.arguments), outcome);
      return outcome;
    };
    if (call.name === "place_order") {
      return reject("Only the user can place the order, by answering yes to a preview. Call preview_order.");
    }
    if (!offered.some((t) => t.name === call.name)) return reject(`There is no tool named ${call.name}.`);
    if (!isObject(call.arguments)) return reject("The arguments must be one JSON object.");
    if (call.name === "cancel_order") {
      if (!recentlyAsked.some(wantsToCancel)) return reject("The user did not ask to cancel an order.");
      const { order_id } = call.arguments;
      const found = await log.call("track_order", order_id === undefined ? {} : { order_id });
      if (!found.ok) return found;
      const order = found.result;
      if (!order.can_cancel) {
        return reject(`This order can no longer be cancelled. Its status is ${order.status}.`);
      }
      cancelling = order;
      return refuse("Not done yet: the system asks the user for a yes first.");
    }
    if (allergyUnclear && ["add_to_cart", "preview_order"].includes(call.name)) {
      return reject("The user has an allergy, but did not say to which food. Ask them first.");
    }
    const args = limited(c, call.name, call.arguments);
    if (call.name === "add_to_cart" && cart.doneBeforeSwitch(args)) {
      return reject(
        'This dish is already in the cart, and its result is above. To change its quantity, use mode "set". Otherwise go on with preview_order.',
      );
    }
    if (call.name === "preview_order" && cart.leaving) {
      return reject(
        "The cart would be empty. Add the new dish first, or tell the user that the cart is empty.",
      );
    }
    if (isLookup(call)) {
      if (lookups.repeats(call.name, args)) {
        return reject(
          "You already made this lookup, and its result is above. Act on it, or answer the user.",
        );
      }
      if (call.name === "get_menu") {
        const menu = await log.call("get_menu", args);
        if (menu.ok) lookups.sawMenu(menu.result);
        return menu;
      }
      const found = await log.call("search_restaurants", args);
      if (found.ok) lookups.sawSearch(found.result);
      return found;
    }
    if (call.name === "add_to_cart") return cart.change(args, reject);
    if (call.name === "preview_order") {
      const previewed = await log.call("preview_order", args);
      if (previewed.ok) preview = previewed.result;
      return previewed;
    }
    return log.call(call.name as ToolName, args);
  }
  return {
    offered,
    run,
    get cancelling() {
      return cancelling;
    },
    get preview() {
      return preview;
    },
  };
}
