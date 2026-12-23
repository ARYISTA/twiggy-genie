import { type AuthInfo, OAuthError, OAuthErrorCode, requireBearerAuth } from "@modelcontextprotocol/server";
import { authenticate, type Commerce, CommerceError } from "@twiggy/commerce";

/** Checks the bearer token of every request. The user id comes from the token's database row and nowhere else. */
export const bearerGate = (ctx: Commerce) =>
  requireBearerAuth({
    verifier: {
      async verifyAccessToken(token): Promise<AuthInfo> {
        try {
          const { userId, expiresAt } = await authenticate(ctx, token);
          return {
            token,
            clientId: "twiggy",
            scopes: [],
            expiresAt: Math.floor(expiresAt.getTime() / 1000),
            extra: { userId },
          };
        } catch (error) {
          if (error instanceof CommerceError)
            throw new OAuthError(OAuthErrorCode.InvalidToken, error.message);
          throw error;
        }
      },
    },
  });

export function userIdOf(auth: AuthInfo | undefined): string {
  const userId = auth?.extra?.userId;
  if (typeof userId !== "string") throw new Error("An MCP request reached a tool without authentication.");
  return userId;
}
