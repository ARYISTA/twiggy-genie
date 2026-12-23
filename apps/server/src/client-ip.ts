import { isIP } from "node:net";

/**
 * The address that rate limits count. Behind a proxy, `header` must be one that the proxy sets itself. The last value
 * is used, because a visitor can send the same header and a proxy adds its own value at the end.
 */
export function clientIp(remote: string | undefined, header: string | undefined): string {
  const forwarded = header?.split(",").at(-1)?.trim() ?? "";
  return isIP(forwarded) ? forwarded : (remote ?? "unknown");
}
