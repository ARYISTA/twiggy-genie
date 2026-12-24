import { Hono } from "hono";
import { type Commerce, cityCentres } from "@twiggy/commerce";
import { DIETS, KNOWN_ALLERGENS } from "@twiggy/contracts";
import type { VoiceService } from "../../voice/elevenlabs.ts";

/** What a sign-up form offers. Public, and the same for everyone. */
export function optionRoutes(ctx: Commerce, genie: boolean, voice: VoiceService | null) {
  let cities: ReturnType<typeof cityCentres> | null = null;
  return new Hono().get("/", async (c) => {
    // Restaurants never move, so this is read once. A failure is not kept.
    cities ??= cityCentres(ctx).catch((error: unknown) => {
      cities = null;
      throw error;
    });
    return c.json({
      genie,
      // What the server's own voice service can do. The browser offers the rest.
      voice: { listen: Boolean(voice), speak: Boolean(voice?.speak) },
      diets: DIETS,
      allergens: KNOWN_ALLERGENS,
      cities: await cities,
    });
  });
}
