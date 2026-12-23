import { z } from "zod";
import { llmConfigSchema } from "@twiggy/genie";

const positive = (fallback: number) => z.coerce.number().positive().default(fallback);

const schema = z.object({
  DATABASE_URL: z.string().min(1, "Copy .env.example to .env first."),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  ALLOWED_HOSTS: z
    .string()
    .default("localhost,127.0.0.1,[::1]")
    .transform((list) =>
      list
        .split(",")
        .map((host) => host.trim())
        .filter(Boolean),
    ),
  SERVICE_TIME: z.string().default("19:00"),
  DELIVERY_SPEED_KMPH: positive(25),
  SIMULATOR_SPEED: positive(1),
  QUOTE_TTL_MINUTES: positive(10),
  ...llmConfigSchema.shape,
});

export function readConfig(env: Record<string, string | undefined>) {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}
