import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { CommerceError } from "@twiggy/commerce";
import { type GenieEvent, genieMessageInputSchema } from "@twiggy/contracts";
import { createConversation, type Genie, getConversation, sendMessage } from "@twiggy/genie";
import { toCommerceError } from "../../errors.ts";
import { readBody } from "../body.ts";
import type { ApiEnv } from "../middleware/auth.ts";

function conversationId(value: string): string {
  if (!z.uuid().safeParse(value).success) {
    throw new CommerceError("NOT_FOUND", "You have no conversation with this id.");
  }
  return value;
}

export function genieRoutes(genie: Genie | null) {
  const app = new Hono<ApiEnv>();
  const required = () => {
    if (!genie)
      throw new CommerceError("GENIE_UNAVAILABLE", "No language model is configured on this server.");
    return genie;
  };
  app.post("/conversations", async (c) =>
    c.json({ conversation_id: await createConversation(required().ctx, c.get("userId")) }, 201),
  );
  app.get("/conversations/:id", async (c) =>
    c.json(await getConversation(required().ctx, c.get("userId"), conversationId(c.req.param("id")))),
  );
  app.post("/conversations/:id/messages", async (c) => {
    const { text } = await readBody(c, genieMessageInputSchema);
    const answer = await sendMessage(required(), {
      userId: c.get("userId"),
      token: c.get("token"),
      conversationId: conversationId(c.req.param("id")),
      text,
    });
    return streamSSE(c, async (stream) => {
      // The turn is finished and stored even if the browser disconnects, so a reload shows what happened.
      let written: Promise<unknown> = Promise.resolve();
      const write = (event: GenieEvent) => {
        written = written.then(() => stream.writeSSE({ data: JSON.stringify(event) })).catch(() => {});
      };
      try {
        await answer(write);
      } catch (error) {
        const { code, message } = toCommerceError(error);
        write({ type: "error", error: { code, message } });
      }
      // The stream closes when this function returns.
      await written;
    });
  });
  return app;
}
