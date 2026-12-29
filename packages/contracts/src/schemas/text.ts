import { z } from "zod";

/**
 * Text from outside, without spaces around it. PostgreSQL cannot store the zero character, nor half of a character that
 * has two parts, so such a text is refused before anything is done with it.
 */
export const textSchema = (longest: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(longest)
    .refine(
      (s) => !s.includes("\0") && s.isWellFormed(),
      "This text holds a character that cannot be stored.",
    );
