import { createApp } from "../../apps/server/src/app.ts";
import {
  conversationCreatedSchema,
  conversationSchema,
  evalTokenResponseSchema,
  type GenieEvent,
  type Order,
  genieEventSchema,
} from "@twiggy/contracts";
import { type FakeStep, fakeProvider, type LlmProvider } from "../../packages/genie/src/index.ts";
import type { TestCommerce } from "./commerce.ts";

/** Genie behind the real HTTP routes. Only the language model is scripted. */
export async function chat(
  t: TestCommerce,
  script: FakeStep[] | LlmProvider,
  profile: object = {},
  token?: string,
) {
  const llm = Array.isArray(script) ? fakeProvider(script) : script;
  const app = createApp(t.ctx, { clientKey: () => Math.random().toString(), allowedHosts: [], llm });
  const request = (path: string, init: RequestInit = {}, as?: string) =>
    app.request(path, { ...init, headers: { Authorization: `Bearer ${as ?? token}` } });
  if (!token) {
    const body = JSON.stringify({ diet: "nonveg", allergens: [], city: "Bengaluru", ...profile });
    const response = await app.request("/api/eval/token", { method: "POST", body });
    token = evalTokenResponseSchema.parse(await response.json()).token;
  }
  const created = await request("/api/genie/conversations", { method: "POST" });
  const { conversation_id } = conversationCreatedSchema.parse(await created.json());
  const post = async (text: string, as?: string): Promise<Response> =>
    request(
      `/api/genie/conversations/${conversation_id}/messages`,
      { method: "POST", body: JSON.stringify({ text }) },
      as,
    );
  const events = async (response: Response): Promise<GenieEvent[]> =>
    (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((e) => genieEventSchema.parse(JSON.parse(e.replace(/^data: /, ""))));
  return {
    llm: llm as ReturnType<typeof fakeProvider>,
    token,
    conversation_id,
    request,
    post,
    events,
    async say(text: string) {
      const all = await events(await post(text));
      const done = all.at(-1);
      if (done?.type !== "done") throw new Error(JSON.stringify(done));
      const tools = all.filter((e) => e.type === "tool_result").map((e) => e.tool);
      return { ...done, events: all, tools, results: all.filter((e) => e.type === "tool_result") };
    },
    history: async () =>
      conversationSchema.parse(await (await request(`/api/genie/conversations/${conversation_id}`)).json()),
    orders: async () => ((await (await request("/api/orders")).json()) as { orders: Order[] }).orders,
    cart: async () =>
      (await (await request("/api/cart")).json()) as {
        total: number;
        items: { dish_id: string; quantity: number }[];
      },
  };
}
