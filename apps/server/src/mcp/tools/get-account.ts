import { z } from "zod";
import { getAccount } from "@twiggy/commerce";
import { accountSchema } from "@twiggy/contracts";
import { defineTool } from "./define.ts";

export const getAccountTool = defineTool({
  name: "get_account",
  title: "Get the user's account",
  description:
    "Show the user's saved addresses with the ids for preview_order, their diet, allergies and budget, and their " +
    "recent orders with the ids for track_order. Nothing can be changed here.",
  input: z.strictObject({}),
  output: accountSchema,
  annotations: { readOnlyHint: true },
  run: getAccount,
});
