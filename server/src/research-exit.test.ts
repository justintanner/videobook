import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { checkResearchExit, RESEARCH_EXIT_CHECK_URL } from "./research-exit.js";
import { testBudget } from "./test-budget.js";
import { createTestCertificates, startExitStandIn, type ExitStandIn, type ExitStandInOptions, type TestCertificates } from "./test-exit-proxy.js";
import { researchProxySetting } from "./ytdlp-binary.js";

const CHECKED_AT = "2026-12-04T17:30:05.000Z";
const SHORT_LIMIT_MS = 1_000;

interface CheckOptions {
  wanted?: string;
  timeoutMs?: number;
  trusted?: boolean;
  signal?: AbortSignal;
}

function firstLine(head: string | undefined): string | undefined {
  return head?.split("\r\n")[0];
}

function headerLines(head: string | undefined): string[] {
  return head?.split("\r\n").slice(1) ?? [];
}

describe("the research exit check through the proxy", () => {
  let certificates: TestCertificates;
  let standIns: ExitStandIn[] = [];

  beforeAll(async () => {
    certificates = await createTestCertificates("www.cloudflare.com");
  }, testBudget(30_000));

  afterEach(async () => {
    await Promise.all(standIns.map((standIn) => standIn.close()));
    standIns = [];
  });

  async function exit(options: ExitStandInOptions = {}): Promise<ExitStandIn> {
    const standIn = await startExitStandIn(certificates, options);
    standIns.push(standIn);
    return standIn;
  }

  function check(proxyUrl: string, options: CheckOptions = {}) {
    const proxy = researchProxySetting({ VIDEOBOOK_RESEARCH_PROXY: proxyUrl });
    if (!proxy) throw new Error("no proxy setting");
    return checkResearchExit(proxy, options.wanted ?? "TH", {
      checkedAt: CHECKED_AT,
      timeoutMs: options.timeoutMs ?? testBudget(10_000),
      ...(options.trusted === false ? {} : { ca: certificates.ca }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }

  async function timedCheck(proxyUrl: string): Promise<{ result: Awaited<ReturnType<typeof check>>; elapsedMs: number }> {
    const started = performance.now();
    const result = await check(proxyUrl, { timeoutMs: SHORT_LIMIT_MS });
    return { result, elapsedMs: performance.now() - started };
  }

  it("asks the trace page over HTTPS: the first line the proxy receives is CONNECT www.cloudflare.com:443", async () => {
    const standIn = await exit();

    await check(standIn.url);

    expect(RESEARCH_EXIT_CHECK_URL).toBe("https://www.cloudflare.com/cdn-cgi/trace");
    expect(standIn.heads.map(firstLine)).toEqual(["CONNECT www.cloudflare.com:443 HTTP/1.1"]);
  });

  it("passes when the exit answers with the schedule's country inside the tunnel", async () => {
    const standIn = await exit();

    const result = await check(standIn.url);

    expect(result).toEqual({ checkedAt: CHECKED_AT, ok: true, country: "TH" });
    expect(headerLines(standIn.heads[0])).toContain("Host: www.cloudflare.com:443");
    expect(standIn.traces.map((trace) => [trace.method, trace.url, trace.headers.host, trace.servername])).toEqual([
      ["GET", "/cdn-cgi/trace", "www.cloudflare.com", "www.cloudflare.com"],
    ]);
  });

  it("names the country when the exit leaves from another one", async () => {
    const standIn = await exit({ answer: { country: "FI" } });

    expect(await check(standIn.url)).toEqual({ checkedAt: CHECKED_AT, ok: false, country: "FI", reason: "the exit leaves from FI, wanted TH" });
  });

  it("fails when the answer names no country", async () => {
    const standIn = await exit({ answer: { country: null } });

    expect(await check(standIn.url)).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "the check's answer names no country" });
  });

  it("fails on an HTTP status other than 200 from the trace page", async () => {
    const standIn = await exit({ answer: { status: 503, country: "TH" } });

    expect(await check(standIn.url)).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "the check answered HTTP 503" });
  });

  it("fails with the proxy's status when it refuses the tunnel", async () => {
    const forbidden = await exit({ tunnel: { refuse: 403 } });
    const unauthorized = await exit({ tunnel: { refuse: 407 } });

    expect(await check(forbidden.url)).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "the proxy refused the tunnel: HTTP 403" });
    expect(await check(unauthorized.url)).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "the proxy refused the tunnel: HTTP 407" });
    expect([...forbidden.traces, ...unauthorized.traces]).toEqual([]);
  });

  it("ends at the limit when the proxy never answers the CONNECT", async () => {
    const standIn = await exit({ tunnel: "never" });

    const { result, elapsedMs } = await timedCheck(standIn.url);

    expect(result).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "no answer in 1 s" });
    expect(elapsedMs).toBeGreaterThanOrEqual(SHORT_LIMIT_MS - 5);
    expect(elapsedMs).toBeLessThan(10_000);
    expect(standIn.heads).toHaveLength(1);
  });

  it("ends at the limit when the TLS handshake inside the tunnel never completes", async () => {
    const standIn = await exit({ tunnel: "no-tls" });

    const { result, elapsedMs } = await timedCheck(standIn.url);

    expect(result).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "no answer in 1 s" });
    expect(elapsedMs).toBeGreaterThanOrEqual(SHORT_LIMIT_MS - 5);
    expect(elapsedMs).toBeLessThan(10_000);
    expect(standIn.traces).toEqual([]);
  });

  it("ends at the limit when the trace page never answers", async () => {
    const standIn = await exit({ answer: "never" });

    const { result, elapsedMs } = await timedCheck(standIn.url);

    expect(result).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "no answer in 1 s" });
    expect(elapsedMs).toBeGreaterThanOrEqual(SHORT_LIMIT_MS - 5);
    expect(elapsedMs).toBeLessThan(10_000);
    expect(standIn.traces).toHaveLength(1);
  });

  it("counts one limit for the CONNECT, the handshake and the answer together", async () => {
    const standIn = await exit({ tunnelDelayMs: 1_200, answerDelayMs: 1_200 });

    const result = await check(standIn.url, { timeoutMs: 2_000 });

    expect(result).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "no answer in 2 s" });
    expect(standIn.traces).toHaveLength(1);
  });

  it("fails when the answer is longer than the limit for a trace", async () => {
    const standIn = await exit({ answer: { body: `loc=TH\n${"x".repeat(20_000)}` } });

    expect(await check(standIn.url)).toEqual({ checkedAt: CHECKED_AT, ok: false, reason: "no answer: answer too long" });
  });

  it("sends the proxy's credentials on the CONNECT and never inside the tunnel", async () => {
    const standIn = await exit();
    const withCredentials = standIn.url.replace("http://", "http://exit-user:exit%20secret@");

    expect(await check(withCredentials)).toEqual({ checkedAt: CHECKED_AT, ok: true, country: "TH" });

    const expected = `Proxy-Authorization: Basic ${Buffer.from("exit-user:exit secret").toString("base64")}`;
    expect(firstLine(standIn.heads[0])).toBe("CONNECT www.cloudflare.com:443 HTTP/1.1");
    expect(headerLines(standIn.heads[0])).toContain(expected);
    expect(standIn.traces).toHaveLength(1);
    expect(standIn.traces[0]?.headers["proxy-authorization"]).toBeUndefined();
    expect(JSON.stringify(standIn.traces[0]?.headers)).not.toContain("exit-user");
  });

  it("fails with a clear reason when the trust store does not know the certificate", async () => {
    const standIn = await exit();

    const result = await check(standIn.url, { trusted: false });

    expect(result).toEqual({
      checkedAt: CHECKED_AT,
      ok: false,
      reason: "the certificate for www.cloudflare.com did not verify: UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    });
    expect(standIn.heads).toHaveLength(1);
    expect(standIn.traces).toEqual([]);
  });

  it("stops at once when the caller aborts the check", async () => {
    const standIn = await exit({ tunnel: "never" });
    const stop = new AbortController();
    const pending = check(standIn.url, { signal: stop.signal });
    const stopped = new Error("download stopped");

    setTimeout(() => stop.abort(stopped), 50);

    await expect(pending).rejects.toBe(stopped);
  });
});
