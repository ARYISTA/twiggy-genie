import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import type { GenieEvent, TraceEntry } from "@twiggy/contracts";
import { clearCart, type Commerce, CommerceError, dishNames, getProfile, schema } from "@twiggy/commerce";
import { type AgentLimits, DEFAULT_LIMITS, runTurn, type TurnResult } from "./agent.ts";
import type { LlmProvider, Message } from "./llm/types.ts";
import { type McpFetch, openTools } from "./tools.ts";

const { conversations, conversationTurns } = schema;

export type Genie = { ctx: Commerce; provider: LlmProvider; mcp: McpFetch; limits?: AgentLimits };

const TURNS_SENT = 8;
const TURNS_WITH_RESULTS = 3;
const TURNS_SUMMED_UP = 10;

export async function createConversation(ctx: Commerce, userId: string): Promise<string> {
  const [row] = await ctx.db
    .insert(conversations)
    .values({
      userId,
      state: { pending: null, spendingLimit: null, avoid: [], offered: [] },
      createdAt: ctx.now(),
    })
    .returning({ id: conversations.id });
  return row!.id;
}

const owned = (userId: string, id: string) => and(eq(conversations.id, id), eq(conversations.userId, userId));
const notFound = () => new CommerceError("NOT_FOUND", "You have no conversation with this id.");

/** Every turn as the page shows it, without the messages for the model. */
const shownTurns = (db: Pick<Commerce["db"], "select">, id: string) =>
  db
    .select({
      user: conversationTurns.userText,
      reply: conversationTurns.reply,
      trace: conversationTurns.trace,
    })
    .from(conversationTurns)
    .where(eq(conversationTurns.conversationId, id))
    .orderBy(asc(conversationTurns.position));

/** The newest turns, oldest first: as many as `historyFor` and `summaryFor` use. */
export async function recentTurns(db: Pick<Commerce["db"], "select">, id: string) {
  const newest = await db
    .select()
    .from(conversationTurns)
    .where(eq(conversationTurns.conversationId, id))
    .orderBy(desc(conversationTurns.position))
    .limit(TURNS_SENT + TURNS_SUMMED_UP);
  return newest.reverse();
}

export async function getConversation(ctx: Commerce, userId: string, id: string) {
  // One snapshot, so that an answer stored in between is not missing or shown as pending too.
  const [row, turns] = await ctx.db.transaction(
    async (tx) => {
      const [found] = await tx.select().from(conversations).where(owned(userId, id));
      if (!found) throw notFound();
      return [found, await shownTurns(tx, id)] as const;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const { answering } = row.state;
  return {
    conversation_id: id,
    awaiting_confirmation: row.state.pending !== null,
    awaiting_cart_replacement: Boolean(row.state.replacement),
    awaiting_cancellation: Boolean(row.state.cancellation),
    pending_message: answering
      ? { text: answering.text, interrupted: !row.busyUntil || row.busyUntil <= ctx.now() }
      : null,
    turns: turns.map((t) => ({ ...t, trace: t.trace as TraceEntry[] })),
  };
}

/** Recent turns for the model. Older tool results are dropped, because they are large and prices may have changed. */
export function historyFor(turns: readonly { userText: string; messages: unknown[] }[]): Message[] {
  const recent = turns.slice(-TURNS_SENT);
  return recent.flatMap((t, i): Message[] => {
    const messages = t.messages as Message[];
    if (i >= recent.length - TURNS_WITH_RESULTS) return messages;
    const last = messages.at(-1);
    const text = last?.role === "assistant" ? last.text : "";
    return [
      { role: "user", text: t.userText },
      { role: "assistant", text, toolCalls: [] },
    ];
  });
}

const WORDS_KEPT = 100;
/**
 * The turns that are too old to be sent, in one line each: what the user wrote and what was done. Written by code, so it
 * costs no model call and holds no prices, allergens or promises that could be out of date.
 */
export function summaryFor(turns: readonly { userText: string; trace: unknown[] }[]): string {
  const old = turns.slice(0, -TURNS_SENT).slice(-TURNS_SUMMED_UP);
  if (!old.length) return "";
  const lines = old.map((t) => {
    const text = t.userText.replace(/\s+/g, " ").trim();
    const done = (t.trace as TraceEntry[]).filter((e) => e.ok && DONE[e.tool]).map((e) => DONE[e.tool]);
    return `- "${text.length > WORDS_KEPT ? `${text.slice(0, WORDS_KEPT)}…` : text}"${done.length ? `: ${[...new Set(done)].join(", ")}` : ""}`;
  });
  return `Earlier in this chat, before the messages below, the user wrote:\n${lines.join("\n")}\nThis is only for reference and already done. Use tools for the current cart and orders.`;
}
const DONE: Record<string, string | undefined> = {
  add_to_cart: "cart changed",
  clear_cart: "cart cleared",
  place_order: "order placed or shown again",
  cancel_order: "order cancelled",
};

/** After a crash, the chat is locked for at most this long. */
const LOCK_MS = 30_000;
const RENEW_EVERY_MS = 10_000;

/**
 * Reserves the conversation for one message. A preview or question waiting for a yes is taken out at the same moment,
 * so it can be confirmed once at most, even if the server stops halfway.
 */
async function claim(ctx: Commerce, userId: string, id: string, text: string) {
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(conversations).where(owned(userId, id)).for("update");
    if (!row) throw notFound();
    const now = ctx.now();
    if (row.busyUntil && row.busyUntil > now) {
      throw new CommerceError("CONVERSATION_BUSY", "Genie is still answering your last message.");
    }
    const answering = { id: randomUUID(), text };
    await tx
      .update(conversations)
      .set({
        busyUntil: new Date(now.getTime() + LOCK_MS),
        state: { ...row.state, pending: null, replacement: null, cancellation: null, answering },
      })
      .where(eq(conversations.id, id));
    return { state: row.state, answerId: answering.id };
  });
}

/** Keeps the lock while the answer is made. It stops by itself when a turn takes longer than it can. */
function keepLocked(ctx: Commerce, mine: SQL | undefined, limits: AgentLimits): () => void {
  const end = performance.now() + limits.turnTimeoutMs + 60_000;
  const timer = setInterval(() => {
    if (performance.now() > end) return clearInterval(timer);
    ctx.db
      .update(conversations)
      .set({ busyUntil: new Date(ctx.now().getTime() + LOCK_MS) })
      .where(mine)
      // The next renewal may work. If none does, the lock expires.
      .catch(() => console.warn("A chat's lock could not be renewed."));
  }, RENEW_EVERY_MS);
  return () => clearInterval(timer);
}

export type IncomingMessage = { userId: string; token: string; conversationId: string; text: string };

/** Answers one message and stores the turn. It throws before any event when the conversation cannot be used. */
export async function sendMessage(
  genie: Genie,
  { userId, token, conversationId, text }: IncomingMessage,
): Promise<(emit: (event: GenieEvent) => void) => Promise<TurnResult>> {
  const { ctx, provider } = genie;
  const limits = genie.limits ?? DEFAULT_LIMITS;
  const { state, answerId } = await claim(ctx, userId, conversationId, text);
  // Not true any more once another message has taken over an expired lock.
  const mine = and(
    eq(conversations.id, conversationId),
    sql`${conversations.state} -> 'answering' ->> 'id' = ${answerId}`,
  );
  const unlock = keepLocked(ctx, mine, limits);

  return async (emit) => {
    const started = performance.now();
    try {
      const [turns, profile, names, tools] = await Promise.all([
        recentTurns(ctx.db, conversationId),
        getProfile(ctx, userId),
        dishNames(ctx),
        openTools(genie.mcp, token),
      ]);
      let result: TurnResult;
      try {
        result = await runTurn({
          provider,
          tools,
          profile,
          history: historyFor(turns),
          summary: summaryFor(turns),
          state,
          text,
          limits,
          now: ctx.now(),
          emit,
          dishNames: names,
          clearCart: () => clearCart(ctx, userId),
        });
      } finally {
        await tools.close();
      }
      await ctx.db.transaction(async (tx) => {
        const stored = await tx
          .update(conversations)
          .set({ state: result.state, busyUntil: null })
          .where(mine)
          .returning({ id: conversations.id });
        if (!stored.length) {
          throw new CommerceError(
            "CONVERSATION_BUSY",
            "This answer took too long, and the chat went on without it.",
          );
        }
        await tx.insert(conversationTurns).values({
          conversationId,
          // Not the number of turns, because old ones may have been removed.
          position: (turns.at(-1)?.position ?? -1) + 1,
          userText: text,
          reply: result.reply,
          messages: result.messages,
          trace: result.trace,
          createdAt: ctx.now(),
        });
      });
      const sum = (key: "inputTokens" | "outputTokens") => result.calls.reduce((n, c) => n + c[key], 0);
      emit({
        type: "done",
        outcome: result.outcome,
        reply: result.reply,
        usage: {
          model_calls: result.calls.length,
          input_tokens: sum("inputTokens"),
          output_tokens: sum("outputTokens"),
          // The last one, when another provider took over in the middle.
          ...(result.calls.length && { provider: result.calls.at(-1)!.provider }),
          ms: Math.round(performance.now() - started),
        },
      });
      return result;
    } catch (error) {
      // The message stays in the state, so that the page can show it as interrupted.
      await ctx.db.update(conversations).set({ busyUntil: null }).where(mine);
      throw error;
    } finally {
      unlock();
    }
  };
}
