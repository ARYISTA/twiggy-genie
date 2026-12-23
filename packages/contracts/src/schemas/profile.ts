import { z } from "zod";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const dietSchema = z.enum(DIETS);
export type Diet = z.infer<typeof dietSchema>;

/** The only allergens the dataset records. Any other allergy cannot be verified against it. */
export const KNOWN_ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export const knownAllergenSchema = z.enum(KNOWN_ALLERGENS);
export type KnownAllergen = z.infer<typeof knownAllergenSchema>;

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const citySchema = z.enum(CITIES);
export type City = z.infer<typeof citySchema>;
