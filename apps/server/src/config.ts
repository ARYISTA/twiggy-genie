import { z } from "zod";
import { SetupError } from "@twiggy/commerce";
import { DEFAULT_LIMITS, llmConfigSchema } from "@twiggy/genie";
import { voiceConfigSchema } from "./voice/elevenlabs.ts";

const positive = (fallback: number) => z.coerce.number().positive().default(fallback);

const HOST_NAME = /^(\[[\da-f:]+\]|[a-z\d]([a-z\d.-]*[a-z\d])?)$/i;

const schema = z.object({
  DATABASE_URL: z
    .string("Copy .env.example to .env first.")
    .regex(/^postgres(ql)?:\/\//, "Must start with postgres:// or postgresql://."),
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
    )
    .pipe(z.array(z.string().regex(HOST_NAME, "Use host names only, without https:// or a port.")).min(1)),
  /**
   * The header in which the hosting platform puts the visitor's address, such as cf-connecting-ip. Set it only behind a
   * proxy that always sets this header itself. Otherwise visitors could choose their own address.
   */
  CLIENT_IP_HEADER: z
    .string()
    .regex(/^[\w-]+$/)
    .optional(),
  SERVICE_TIME: z
    .string()
    .regex(/^(live|([01]\d|2[0-3]):[0-5]\d)$/, "Use HH:MM or live.")
    .default("19:00"),
  DELIVERY_SPEED_KMPH: positive(25),
  SIMULATOR_SPEED: positive(1),
  QUOTE_TTL_MINUTES: positive(10),
  /** What one model call may cost at most, estimated before it is sent. Instructions and tools need about 3,000. */
  LLM_INPUT_TOKEN_BUDGET: z.coerce.number().int().min(6000).default(DEFAULT_LIMITS.maxInputTokens),
  ...llmConfigSchema.shape,
  ...voiceConfigSchema.shape,
});

export function readConfig(env: Record<string, string | undefined>) {
  // Hosting dashboards store a cleared field as empty text.
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()));
  const result = schema.safeParse(given);
  if (!result.success) throw new SetupError(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}
