import http from "node:http";
import crypto from "node:crypto";
import { once } from "node:events";
import { appState } from "../app-state.js";
import { localOrigin } from "../http-access.js";
import { createXOAuth } from "../usage-providers.js";
import { readTokens, writeTokens, type XTokenStore } from "./x-tokens.js";
import {
  clearXAccount,
  fetchXAccount,
  resolveXAccount,
  xPostMaxCharacters,
  type XSubscriptionType,
} from "./account.js";

export const X_CALLBACK_PATH = "/api/x/callback";
const LOCAL_CALLBACK = new URL("http://127.0.0.1:8765/callback");
const SCOPES = [
  "tweet.read",
  "tweet.write",
  "media.write",
  "users.read",
  "offline.access",
].join(" ");
const FLOW_TIMEOUT_MS = 5 * 60_000;

interface PendingFlow {
  status: "pending";
  stateParam: string;
  redirect: URL;
  exchange: (code: string) => Promise<void>;
  server?: http.Server;
  timeoutHandle: NodeJS.Timeout;
}

type FlowState = PendingFlow | { status: "exchanging" } | { status: "failed"; error: string };

let activeFlow: FlowState | null = null;

function callbackUrl(origin?: string): URL {
  if (origin === undefined || localOrigin(origin)) return LOCAL_CALLBACK;
  const allowed = process.env.VIDEOBOOK_X_CALLBACK_ORIGIN?.trim() || "https://vb.superlzy.com";
  if (origin !== allowed || !origin.startsWith("https://") || URL.parse(origin)?.origin !== origin) {
    throw new Error("This site is not configured for X. Set VIDEOBOOK_X_CALLBACK_ORIGIN to the site's HTTPS origin.");
  }
  return new URL(X_CALLBACK_PATH, origin);
}

function stopWaiting(flow: PendingFlow): void {
  clearTimeout(flow.timeoutHandle);
  flow.server?.close();
}

const SUCCESS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>X connected</title>
<style>body{background:#0a0a0a;color:#e6f7ff;font:14px/1.5 -apple-system,system-ui,monospace;display:grid;place-items:center;height:100vh;margin:0}div{padding:24px 28px;border:1px solid #1f3550;border-radius:8px;background:#0d1623}h1{margin:0 0 8px;font-size:15px;color:#7ec7ff;letter-spacing:.08em;text-transform:uppercase}p{margin:0;color:#9fbedb}</style>
</head><body><div><h1>X connected</h1><p>Token saved. You can close this tab and return to the app.</p></div></body></html>`;

function buildErrorHtml(message: string): string {
  const safe = message.replace(/[&<>]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;",
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>X connect failed</title>
<style>body{background:#0a0a0a;color:#fee;font:14px/1.5 -apple-system,system-ui,monospace;display:grid;place-items:center;height:100vh;margin:0}div{padding:24px 28px;border:1px solid #5a1f1f;border-radius:8px;background:#1d0d0d;max-width:520px}h1{margin:0 0 8px;font-size:15px;color:#ff9f9f;letter-spacing:.08em;text-transform:uppercase}p{margin:0;color:#dba}</style>
</head><body><div><h1>X connect failed</h1><p>${safe}</p></div></body></html>`;
}

interface Authorization {
  clientId: string;
  clientSecret: string;
  verifier: string;
  redirect: URL;
  store: XTokenStore;
}

async function exchangeCodeForTokens(auth: Authorization, code: string): Promise<void> {
  const { clientId, clientSecret, verifier, redirect, store } = auth;
  const oauth = createXOAuth({ clientId, clientSecret });
  const tok = await oauth.post.v2.oauth2.token({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect.href,
    code_verifier: verifier,
  });
  if (!tok.refresh_token) {
    throw new Error("X did not return a refresh token. Check that the offline.access scope is granted.");
  }
  await writeTokens({
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    expires_at: new Date(Date.now() + tok.expires_in * 1000).toISOString(),
  }, store);
  await rememberConnectedAccount(store);
}

/**
 * Cache which account the fresh tokens belong to and its subscription tier.
 * A failed lookup clears the cache so a previous account's tier cannot leak
 * onto the new one; the status call retries the lookup later.
 */
async function rememberConnectedAccount(store: XTokenStore): Promise<void> {
  try {
    await fetchXAccount({ store });
  } catch {
    await clearXAccount(store);
  }
}

export async function handleXCallback(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  const flow = activeFlow;
  const url = URL.parse(req.url ?? "", LOCAL_CALLBACK);
  if (req.method !== "GET" || !url || (url.pathname !== X_CALLBACK_PATH && url.pathname !== LOCAL_CALLBACK.pathname)) {
    res.writeHead(404).end();
    return;
  }
  if (flow?.status !== "pending" || url.pathname !== flow.redirect.pathname
    || url.searchParams.get("state") !== flow.stateParam) {
    res.writeHead(400).end(buildErrorHtml("Invalid or expired X authorization. Start a new connection in Videobook."));
    return;
  }

  stopWaiting(flow);
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.has("error")) {
    const error = url.searchParams.get("error") === "access_denied"
      ? "X authorization was declined."
      : "X did not return an authorization code.";
    activeFlow = { status: "failed", error };
    res.writeHead(400).end(buildErrorHtml(error));
    return;
  }

  activeFlow = { status: "exchanging" };
  try {
    await flow.exchange(code);
    activeFlow = null;
    res.writeHead(200).end(SUCCESS_HTML);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    activeFlow = { status: "failed", error };
    res.writeHead(500).end(buildErrorHtml(error));
  }
}

async function listenLocally(server: http.Server): Promise<void> {
  const { hostname, port } = LOCAL_CALLBACK;
  try {
    server.listen(Number(port), hostname);
    await once(server, "listening");
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not start local listener on ${hostname}:${port}: ${reason}. Close any other process using that port and try again.`);
  }
}

export async function startOAuthFlow(
  origin?: string,
  store: XTokenStore = appState,
): Promise<{ authorize_url: string }> {
  const clientId = process.env.X_CLIENT_ID;
  const clientSecret = process.env.X_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "X_CLIENT_ID and X_CLIENT_SECRET must be set in .env before connecting. "
        + "Get them from console.x.com → your app → OAuth 2.0 settings.",
    );
  }

  const redirect = callbackUrl(origin);
  if (activeFlow?.status === "exchanging") throw new Error("X authorization is already finishing.");
  if (activeFlow?.status === "pending") stopWaiting(activeFlow);

  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto
    .createHash("sha256")
    .update(verifier)
    .digest("base64url");
  const stateParam = crypto.randomBytes(16).toString("hex");

  const authURL = new URL("https://x.com/i/oauth2/authorize");
  authURL.searchParams.set("response_type", "code");
  authURL.searchParams.set("client_id", clientId);
  authURL.searchParams.set("redirect_uri", redirect.href);
  authURL.searchParams.set("scope", SCOPES);
  authURL.searchParams.set("state", stateParam);
  authURL.searchParams.set("code_challenge", challenge);
  authURL.searchParams.set("code_challenge_method", "S256");

  const server = redirect === LOCAL_CALLBACK ? http.createServer(handleXCallback) : undefined;
  const flow: PendingFlow = {
    status: "pending",
    stateParam,
    redirect,
    exchange: (code) => exchangeCodeForTokens({ clientId, clientSecret, verifier, redirect, store }, code),
    server,
    timeoutHandle: setTimeout(() => {
      if (activeFlow !== flow) return;
      stopWaiting(flow);
      activeFlow = { status: "failed", error: "OAuth flow timed out after 5 minutes" };
    }, FLOW_TIMEOUT_MS).unref(),
  };
  activeFlow = flow;
  if (server) {
    try {
      await listenLocally(server);
    } catch (err) {
      stopWaiting(flow);
      if (activeFlow === flow) activeFlow = null;
      throw err;
    }
  }
  return { authorize_url: authURL.href };
}

interface OAuthFlowAccount {
  username: string;
  subscription_type: XSubscriptionType;
}

interface OAuthFlowStatus {
  connected: boolean;
  pending: boolean;
  has_credentials: boolean;
  error?: string;
  expires_at?: string;
  account: OAuthFlowAccount | null;
  post_max_characters: number;
}

interface OAuthFlowStatusOptions {
  /** Re-read the account from X instead of trusting the cached tier. */
  refreshAccount?: boolean;
  fetchImpl?: typeof fetch;
}

export async function getOAuthFlowStatus(
  store: XTokenStore = appState,
  options: OAuthFlowStatusOptions = {},
): Promise<OAuthFlowStatus> {
  const tokens = await readTokens(store);
  const connected = tokens !== null;
  const pending = activeFlow?.status === "pending" || activeFlow?.status === "exchanging";
  const error = activeFlow?.status === "failed" ? activeFlow.error : undefined;
  const has_credentials = Boolean(
    process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET,
  );
  const account = connected && !pending
    ? await resolveXAccount({
      store,
      fetchImpl: options.fetchImpl,
      refresh: options.refreshAccount,
    })
    : null;
  return {
    connected,
    pending,
    has_credentials,
    error,
    expires_at: tokens?.expires_at,
    account: account
      ? { username: account.username, subscription_type: account.subscription_type }
      : null,
    post_max_characters: xPostMaxCharacters(account?.subscription_type ?? null),
  };
}
