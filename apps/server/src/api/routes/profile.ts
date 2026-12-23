import { Hono } from "hono";
import { addAddress, type Commerce, getProfile, updateProfile } from "@twiggy/commerce";
import { addressInputSchema, profileUpdateSchema } from "@twiggy/contracts";
import { readBody } from "../body.ts";
import type { ApiEnv } from "../middleware/auth.ts";

export const profileRoutes = (ctx: Commerce) =>
  new Hono<ApiEnv>()
    .get("/", async (c) => c.json(await getProfile(ctx, c.get("userId"))))
    .patch("/", async (c) =>
      c.json(await updateProfile(ctx, c.get("userId"), await readBody(c, profileUpdateSchema))),
    )
    .post("/addresses", async (c) =>
      c.json(await addAddress(ctx, c.get("userId"), await readBody(c, addressInputSchema)), 201),
    );
