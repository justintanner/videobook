import { createHash } from "node:crypto";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { expect, it } from "vitest";
import { createApp } from "../app.js";
import { configureProviderEndpoints } from "../media/endpoints.js";
import { getOAuthFlowStatus, startOAuthFlow } from "./oauth-flow.js";

it("exchanges a hosted X code once with the original redirect URI and PKCE verifier", async () => {
  const services = createApp({ ui: false });
  const exchanges: URLSearchParams[] = [];
  services.app.post("/2/oauth2/token", async (req, res) => {
    exchanges.push(new URLSearchParams(await text(req)));
    res.json({ access_token: "test-access", refresh_token: "test-refresh", expires_in: 7200, token_type: "bearer" });
  });
  services.app.get("/2/users/me", (_req, res) => {
    res.json({ data: { id: "1", name: "Test User", username: "testuser", subscription_type: "Premium" } });
  });
  const server = services.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Videobook did not start");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const restoreEndpoints = configureProviderEndpoints({ xBaseURL: baseUrl });
  const originalOrigin = process.env.VIDEOBOOK_X_CALLBACK_ORIGIN;
  const origin = "https://video.example";
  process.env.VIDEOBOOK_X_CALLBACK_ORIGIN = origin;
  process.env.X_CLIENT_ID = "test-client";
  process.env.X_CLIENT_SECRET = "test-secret";
  try {
    await expect(startOAuthFlow("https://vb.superlzy.com")).rejects.toThrow("VIDEOBOOK_X_CALLBACK_ORIGIN");
    const auth = new URL((await startOAuthFlow(origin)).authorize_url);
    expect(auth.searchParams.get("redirect_uri")).toBe(origin + "/api/x/callback");
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    const callback = `${baseUrl}/api/x/callback?state=${auth.searchParams.get("state")}&code=one-use`;
    const response = await fetch(callback, { headers: { Origin: baseUrl, "Sec-Fetch-Site": "same-origin" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("X connected");
    expect((await fetch(callback)).status).toBe(400);
    expect(exchanges).toHaveLength(1);
    expect(Object.fromEntries(exchanges[0])).toMatchObject({
      code: "one-use", grant_type: "authorization_code", redirect_uri: origin + "/api/x/callback",
    });
    const verifier = exchanges[0].get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(auth.searchParams.get("code_challenge"));
    expect(await getOAuthFlowStatus()).toMatchObject({
      pending: false, connected: true, account: { username: "testuser" },
    });
  } finally {
    delete process.env.X_CLIENT_ID;
    delete process.env.X_CLIENT_SECRET;
    if (originalOrigin === undefined) delete process.env.VIDEOBOOK_X_CALLBACK_ORIGIN;
    else process.env.VIDEOBOOK_X_CALLBACK_ORIGIN = originalOrigin;
    restoreEndpoints();
    await services.voiceSessions.close();
    await services.mcpHandler.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
