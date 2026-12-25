import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { Client } from "@modelcontextprotocol/client";
import type { Engine } from "videobook-engine";
import { YtDlp } from "ytdlp-nodejs";
import { DOWNLOAD_FAILURE_METADATA_KEY, downloadFailureMessage, isTikTokUrl } from "../download-recovery.js";
import {
  applyRequestedDownloadRange,
  classifyDownloadFailure,
  configureDownloadClockForTests,
  downloadVideoFile,
  fetchVideoInfo,
  isImageContent,
  imageExtension,
  openYtdlpSession,
} from "./download-video.js";
import { closeEngineForTest, createEngineForTest } from "../engine.js";
import { probeVideo, runFfmpeg } from "../ffmpeg.js";
import { queue, registerJobHandler, waitForJob } from "../queue.js";
import { createTestClient } from "../test-client.js";
import { testBudget } from "../test-budget.js";
import { materializeVideoFixture } from "../test-media-fixtures.js";
import { ytdlpRunOptions } from "../ytdlp-binary.js";
import { RESEARCH_ROUTE_METADATA_KEY } from "../research-exit.js";
import { createTestCertificates, startExitStandIn, type ExitStandIn, type TestCertificates } from "../test-exit-proxy.js";

type FakeStep = "probe" | "info" | "download";

interface FakeYtdlpCall {
  step: FakeStep;
  args: string[];
  cookies: string | null;
}

interface FakeYtdlpConfig {
  targets?: string;
  error?: string;
  failures?: Partial<Record<FakeStep, number>>;
  refuse?: "direct" | "always";
  refusal?: string;
  refuseStep?: FakeStep;
  info?: Record<string, unknown>;
  hangThroughProxy?: boolean;
}

const TIKTOK_URL = "https://www.tiktok.com/@creator/video/7430000000000000001";
const OTHER_URL = "http://127.0.0.1:9/video/1";
const FORBIDDEN = "[TikTok] 7430000000000000001: Unable to download webpage: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)";
const HOME_REGION_ONLY = "[TikTok] 7430000000000000001: Video not available, status code 10231";
const BOT_CHECK = "[youtube] jb2hghEJ_TM: Sign in to confirm you’re not a bot. This helps protect our community. "
  + "Use --cookies-from-browser or --cookies for the authentication. "
  + "See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies. "
  + "Also see  https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies  for tips on effectively exporting YouTube cookies";
const IMPERSONATE_TARGETS = [
  "[info] Available impersonate targets",
  "Client          OS           Source",
  "--------------------------------------",
  "Firefox         -            curl_cffi>=0.10 (unavailable)",
  "Chrome-136      Macos-15     curl_cffi",
  "Safari-18.0     Ios-18.0     curl_cffi",
  "",
].join("\n");

const FAKE_YTDLP_SCRIPT = [
  `#!${process.execPath}`,
  "const fs = require(\"node:fs\");",
  "const path = require(\"node:path\");",
  "const config = JSON.parse(fs.readFileSync(path.join(__dirname, \"config.json\"), \"utf8\"));",
  "const args = process.argv.slice(2);",
  "const step = args.includes(\"--list-impersonate-targets\") ? \"probe\" : args.includes(\"--dump-single-json\") ? \"info\" : \"download\";",
  "const cookiesAt = args.indexOf(\"--cookies\");",
  "const cookies = cookiesAt < 0 ? null : fs.readFileSync(args[cookiesAt + 1], \"utf8\");",
  "fs.appendFileSync(path.join(__dirname, \"calls.jsonl\"), JSON.stringify({ step, args, cookies }) + \"\\n\");",
  "if (step === \"probe\") { process.stdout.write(config.targets); process.exit(0); }",
  "const proxied = args.includes(\"--proxy\");",
  "const refusing = config.refuse === \"always\" || (config.refuse === \"direct\" && !proxied);",
  "if (refusing && (!config.refuseStep || config.refuseStep === step)) { process.stderr.write(\"ERROR: \" + config.refusal + \"\\n\"); process.exit(1); }",
  "if (proxied && config.hangThroughProxy) { setInterval(() => undefined, 1000); return; }",
  "if (cookies !== null) fs.appendFileSync(args[cookiesAt + 1], \"# rewritten by yt-dlp\\n\");",
  "const counter = path.join(__dirname, step + \".count\");",
  "const count = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, \"utf8\")) : 0) + 1;",
  "fs.writeFileSync(counter, String(count));",
  "if (count <= (config.failures[step] ?? 0)) { process.stderr.write(\"ERROR: \" + config.error + \"\\n\"); process.exit(1); }",
  "if (step === \"info\") { process.stdout.write(JSON.stringify(config.info) + \"\\n\"); process.exit(0); }",
  "fs.copyFileSync(config.fixture, args[args.indexOf(\"-o\") + 1]);",
  "",
].join("\n");

async function writeFakeYtdlp(directory: string, config: FakeYtdlpConfig = {}): Promise<string> {
  const fixture = await materializeVideoFixture({ width: 64, height: 64, durationSec: 1, fps: 10, source: "color", audio: false });
  await writeFile(join(directory, "config.json"), JSON.stringify({
    targets: config.targets ?? IMPERSONATE_TARGETS,
    error: config.error ?? FORBIDDEN,
    failures: config.failures ?? {},
    ...(config.refuse ? { refuse: config.refuse } : {}),
    refusal: config.refusal ?? HOME_REGION_ONLY,
    ...(config.refuseStep ? { refuseStep: config.refuseStep } : {}),
    ...(config.hangThroughProxy ? { hangThroughProxy: true } : {}),
    info: config.info ?? { title: "Rank one", uploader: "creator", extractor: "TikTok", ext: "mp4", vcodec: "h264", duration: 1 },
    fixture,
  }));
  const path = join(directory, "yt-dlp");
  await writeFile(path, FAKE_YTDLP_SCRIPT);
  await chmod(path, 0o755);
  return path;
}

async function fakeCalls(directory: string, step?: FakeStep): Promise<FakeYtdlpCall[]> {
  const log = await readFile(join(directory, "calls.jsonl"), "utf8").catch(() => "");
  const calls = log.split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeYtdlpCall);
  return step ? calls.filter((call) => call.step === step) : calls;
}

function withoutTikTokArgs(args: readonly string[]): string[] {
  return args.filter((arg, index) =>
    !["--impersonate", "--cookies"].includes(arg) && !["--impersonate", "--cookies"].includes(args[index - 1] ?? ""));
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("applyRequestedDownloadRange", () => {
  it("persists an exact first-30-seconds original", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "videobook-download-range-"));
    const engineRoot = join(tempDir, "engine");
    const engine = createEngineForTest(engineRoot);
    try {
      const artifact = await engine.artifacts.create("vid", "range-source");
      if (!artifact.ok) throw new Error(artifact.error.message);
      const sourcePath = join(tempDir, "source.mp4");
      await runFfmpeg([
        "-y",
        "-f", "lavfi", "-i", "color=c=black:s=16x16:d=32:r=10",
        "-pix_fmt", "yuv420p",
        "-c:v", "libx264", "-preset", "ultrafast",
        "-movflags", "+faststart",
        sourcePath,
      ]);
      const written = await engine.files.writeFromPath(
        artifact.value.artifactId,
        "original.mp4",
        sourcePath,
      );
      if (!written.ok) throw new Error(written.error.message);

      const applied = await applyRequestedDownloadRange(
        engine,
        artifact.value.artifactId,
        artifact.value.path,
        written.value,
        { start: 0, end: 30 },
      );

      const media = await probeVideo(written.value);
      expect(applied).toBe(true);
      expect(media.duration).toBeGreaterThanOrEqual(29.9);
      expect(media.duration).toBeLessThanOrEqual(30.05);
    } finally {
      closeEngineForTest(engineRoot, engine);
      await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});

describe("validateDownloadOutput (RC1)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "videocity-dl-validate-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3 });
  });

  async function writeValidMp4(path: string): Promise<void> {
    await runFfmpeg([
      "-y",
      "-f", "lavfi", "-i", "color=c=black:s=16x16:d=0.1:r=10",
      "-pix_fmt", "yuv420p",
      "-c:v", "libx264", "-preset", "ultrafast",
      "-movflags", "+faststart",
      path,
    ]);
  }

  it("succeeds when output file exists and contains a valid mp4", async () => {
    const { validateDownloadOutput } = await import("./download-video.js");
    const outputPath = join(tempDir, "original.mp4");
    await writeValidMp4(outputPath);

    // Should not throw
    await validateDownloadOutput(outputPath);
  });

  it("throws when the file is non-empty but not a decodable container", async () => {
    // Regression: yt-dlp can finalize a non-empty mp4 missing its moov atom
    // when --download-sections is interrupted. The size check passed but
    // process_video would then fail mid-pipeline and strand the asset.
    const { validateDownloadOutput } = await import("./download-video.js");
    const { access } = await import("node:fs/promises");
    const outputPath = join(tempDir, "original.mp4");
    await writeFile(outputPath, "fake-video-content-no-moov-atom");

    await expect(validateDownloadOutput(outputPath)).rejects.toThrow(/unreadable video/i);
    // Broken file is removed so a retry doesn't trip on stale bytes.
    await expect(access(outputPath)).rejects.toThrow();
  });

  it("throws when output file is missing and .part file exists", async () => {
    const { validateDownloadOutput } = await import("./download-video.js");
    const outputPath = join(tempDir, "original.mp4");
    // Only .part file exists (simulating failed download)
    await writeFile(outputPath + ".part", "");

    await expect(validateDownloadOutput(outputPath)).rejects.toThrow(/download incomplete/i);
  });

  it("removes the .part file when cleaning up failed download", async () => {
    const { validateDownloadOutput } = await import("./download-video.js");
    const { access } = await import("node:fs/promises");
    const outputPath = join(tempDir, "original.mp4");
    await writeFile(outputPath + ".part", "");

    await expect(validateDownloadOutput(outputPath)).rejects.toThrow();

    // .part file should be cleaned up
    await expect(access(outputPath + ".part")).rejects.toThrow();
  });

  it("throws when output file is missing and no .part file exists", async () => {
    const { validateDownloadOutput } = await import("./download-video.js");
    const outputPath = join(tempDir, "original.mp4");
    // Nothing exists

    await expect(validateDownloadOutput(outputPath)).rejects.toThrow(/download failed/i);
  });

  it("throws when output file exists but is 0 bytes", async () => {
    const { validateDownloadOutput } = await import("./download-video.js");
    const outputPath = join(tempDir, "original.mp4");
    await writeFile(outputPath, ""); // 0 bytes

    await expect(validateDownloadOutput(outputPath)).rejects.toThrow(/empty/i);
  });
});

describe("isImageContent", () => {
  it("returns true for image extensions with no video codec", () => {
    expect(isImageContent({ ext: "jpg", vcodec: "none" })).toBe(true);
    expect(isImageContent({ ext: "webp", vcodec: "none" })).toBe(true);
    expect(isImageContent({ ext: "JPG", vcodec: "none" })).toBe(true);
  });

  it("returns true for png with no vcodec field", () => {
    expect(isImageContent({ ext: "png" })).toBe(true);
    expect(isImageContent({ ext: "PNG" })).toBe(true);
  });

  it("returns false for mp4", () => {
    expect(isImageContent({ ext: "mp4", vcodec: "h264" })).toBe(false);
    expect(isImageContent({ ext: "mp4" })).toBe(false);
  });

  it("returns false when no ext is set", () => {
    expect(isImageContent({})).toBe(false);
  });

  it("returns false for image ext with a real video codec", () => {
    expect(isImageContent({ ext: "jpg", vcodec: "h264" })).toBe(false);
  });
});

describe("imageExtension", () => {
  it("returns matching extension for supported image exts", () => {
    expect(imageExtension({ ext: "jpg" })).toBe(".jpg");
    expect(imageExtension({ ext: "png" })).toBe(".png");
    expect(imageExtension({ ext: "webp" })).toBe(".webp");
  });

  it("defaults to .jpg when ext is missing", () => {
    expect(imageExtension({})).toBe(".jpg");
  });

  it("defaults to .jpg for non-image ext", () => {
    expect(imageExtension({ ext: "mp4" })).toBe(".jpg");
  });
});

describe("download failure reasons", () => {
  it("retries only blocks, rate limits, server errors and network failures", () => {
    const messages = [
      "yt-dlp exited with code 1: 7430000000000000001: Unable to download webpage: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)",
      "yt-dlp exited with code 1: 7430000000000000001: Unable to download webpage: HTTP Error 429: Too Many Requests",
      "yt-dlp exited with code 1: 7430000000000000001: Unable to download webpage: HTTP Error 503: Service Unavailable",
      "yt-dlp exited with code 1: 7430000000000000001: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>",
      "yt-dlp exited with code 1: unable to download video data: Failed to perform, curl: (28) Operation timed out after 20001 milliseconds",
      "yt-dlp exited with code 1: 7430000000000000001: Video not available, status code 10231",
      "yt-dlp exited with code 1: 7430000000000000001: You do not have permission to view this post. Log into an account that has access",
      "yt-dlp exited with code 1: dQw4w9WgXcQ: Video unavailable. This video has been removed by the uploader",
      "yt-dlp exited with code 1: 7430000000000000001: Your IP address is blocked from accessing this post",
      "yt-dlp exited with code 1: dQw4w9WgXcQ: The uploader has not made this video available in your country",
      "yt-dlp exited with code 1: 7430000000000000001: TikTok is requiring login for access to this content",
      "Download produced an empty file",
    ];
    expect(messages.map((message) => {
      const failure = classifyDownloadFailure(message);
      return [failure.class, failure.transient];
    })).toEqual([
      ["forbidden", true],
      ["rate-limited", true],
      ["server-error", true],
      ["network", true],
      ["network", true],
      ["geo-blocked", false],
      ["private", false],
      ["removed", false],
      ["geo-blocked", false],
      ["geo-blocked", false],
      ["login-required", false],
      ["error", false],
    ]);
  });

  it("keeps the class and the tail of yt-dlp's message", () => {
    expect(classifyDownloadFailure(
      "Failed to fetch video info: yt-dlp exited with code 1: 7430000000000000001: Unable to extract universal data for rehydration; "
      + "please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. "
      + "Confirm you are on the latest version using  yt-dlp -U",
    ).reason).toBe("error: 7430000000000000001: Unable to extract universal data for rehydration");

    expect(classifyDownloadFailure(
      "Failed to fetch video info: yt-dlp exited with code 1: 7710104877342461191: Video not available, status code 10231; "
      + "please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template.",
    ).reason).toBe("geo-blocked: 7710104877342461191: TikTok shows this post only in its home region (status code 10231, cross_border_violation)");

    const long = classifyDownloadFailure(`yt-dlp exited with code 1: ${"x".repeat(500)} HTTP Error 429: Too Many Requests`);
    expect(long.reason).toMatch(/^rate-limited: …x+ HTTP Error 429: Too Many Requests$/u);
    expect(long.reason).toHaveLength("rate-limited: ".length + 240);
  });

  it("keeps the site's refusal instead of yt-dlp's cookie instructions", () => {
    const botCheck = classifyDownloadFailure(
      "Failed to fetch video info: yt-dlp exited with code 1: jb2hghEJ_TM: Sign in to confirm you’re not a bot. This helps protect our community. "
      + "Use --cookies-from-browser or --cookies for the authentication. "
      + "See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies. "
      + "Also see  https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies  for tips on effectively exporting YouTube cookies",
    );
    expect(botCheck.class).toBe("login-required");
    expect(botCheck.reason).toBe("login-required: jb2hghEJ_TM: Sign in to confirm you’re not a bot. This helps protect our community.");

    expect(classifyDownloadFailure(
      "yt-dlp exited with code 1: 123456: This video is only available for registered users. "
      + "Use --cookies, --cookies-from-browser, --username and --password, --netrc-cmd, or --netrc (vimeo) to provide account credentials",
    ).reason).toBe("login-required: 123456: This video is only available for registered users.");

    expect(classifyDownloadFailure("Use --cookies-from-browser or --cookies for the authentication.").reason)
      .toBe("login-required: Use --cookies-from-browser or --cookies for the authentication.");
  });

  it("recognises TikTok hosts only", () => {
    expect([
      TIKTOK_URL,
      "https://vm.tiktok.com/ZMabc123/",
      "https://tiktok.com/@creator",
      "https://example.com/www.tiktok.com/video/1",
      "https://nottiktok.com/@creator/video/1",
      "not a url",
      "javascript://www.tiktok.com/1",
    ].map(isTikTokUrl)).toEqual([true, true, true, false, false, false, false]);
  });

  it("explains TikTok sign-in for both new and previously clipped download errors", () => {
    const reason = classifyDownloadFailure("This post may not be comfortable for some audiences. Log in for access. Use --cookies-from-browser or --cookies for the authentication.").reason;
    const clipped = "login-required: …st may not be comfortable for some audiences. Log in for access. Use --cookies-from-browser or --cookies for the authentication.";
    expect(downloadFailureMessage(TIKTOK_URL, reason)).toMatch(/^TikTok sign-in required\.\n.*choose a saved video file/u);
    expect(downloadFailureMessage(TIKTOK_URL, clipped)).toBe(downloadFailureMessage(TIKTOK_URL, reason));
    expect(downloadFailureMessage(OTHER_URL, reason)).toBe(reason);
    const badFile = "login-required: cookies file does not look like a Netscape format cookies file";
    expect(downloadFailureMessage(TIKTOK_URL, badFile)).toBe(badFile);
  });
});

describe("TikTok yt-dlp session", () => {
  const previousPath = process.env.VIDEOBOOK_YTDLP_PATH;
  const previousCookies = process.env.VIDEOBOOK_YTDLP_COOKIES;
  const previousChromeProfile = process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE;
  const previousChromeOnLogin = process.env.VIDEOBOOK_YTDLP_CHROME_ON_LOGIN;
  let dir: string;
  let fake: string;
  let sleeps: number[];
  let clock: number;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-ytdlp-session-"));
    sleeps = [];
    clock = 1_000_000;
    configureDownloadClockForTests({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });
    delete process.env.VIDEOBOOK_YTDLP_COOKIES;
    delete process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE;
    delete process.env.VIDEOBOOK_YTDLP_CHROME_ON_LOGIN;
  });

  afterEach(async () => {
    configureDownloadClockForTests(null);
    restoreEnv("VIDEOBOOK_YTDLP_PATH", previousPath);
    restoreEnv("VIDEOBOOK_YTDLP_COOKIES", previousCookies);
    restoreEnv("VIDEOBOOK_YTDLP_CHROME_PROFILE", previousChromeProfile);
    restoreEnv("VIDEOBOOK_YTDLP_CHROME_ON_LOGIN", previousChromeOnLogin);
    await rm(dir, { recursive: true, force: true });
  });

  async function useFake(config?: FakeYtdlpConfig): Promise<YtDlp> {
    fake = await writeFakeYtdlp(dir, config);
    process.env.VIDEOBOOK_YTDLP_PATH = fake;
    return new YtDlp(ytdlpRunOptions());
  }

  function open(url: string, bookId: string = randomUUID()) {
    return openYtdlpSession({ url, bookId, binaryPath: fake });
  }

  const signInError = "[TikTok] This post may not be comfortable for some audiences. Log in for access.";

  it.each([
    ["sign-in required", signInError],
    ["asked to log into an account", "Please log into your account to view this post."],
    ["an account with access is required", `You do not have permission to view this post. Log into an account that has access. ${"x".repeat(400)}`],
  ])("switches to the dedicated profile once across a user-added TikTok download when %s", async (_label, prompt) => {
    await writeFile(join(dir, "Preferences"), "{}");
    process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = dir;
    process.env.VIDEOBOOK_YTDLP_CHROME_ON_LOGIN = "1";
    const cookies = join(dir, "cookies.txt");
    await writeFile(cookies, "# Netscape HTTP Cookie File\n");
    process.env.VIDEOBOOK_YTDLP_COOKIES = cookies;
    const session = await openYtdlpSession({ url: TIKTOK_URL, bookId: randomUUID(), binaryPath: ytdlpRunOptions().binaryPath, userAddedLink: true });
    try {
      expect(await session.run(async () => session.args)).toContain("--cookies");
      expect(session.args).not.toContain("--cookies-from-browser");
      await session.run(async () => {
        if (!session.args.includes("--cookies-from-browser")) throw new Error(prompt);
      });
      expect(session.attempts).toBe(2);
      expect(session.args).toContain(`chrome:${dir}`);
      expect(session.args).not.toContain("--cookies");
      await expect(session.run(async () => { throw new Error(prompt); })).rejects.toThrow(prompt);
      expect(session.attempts).toBe(1);
    } finally {
      await session.close();
    }
  });

  it.each([
    ["automatic research", TIKTOK_URL, false, "1", signInError],
    ["an operator who opted out", TIKTOK_URL, true, "0", signInError],
    ["another site", OTHER_URL, true, "1", signInError],
    ["a removed post", TIKTOK_URL, true, "1", "This post has been removed"],
  ] as const)("keeps Chrome out of the retry for %s", async (_case, url, userAddedLink, setting, error) => {
    await writeFile(join(dir, "Preferences"), "{}");
    process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = dir;
    process.env.VIDEOBOOK_YTDLP_CHROME_ON_LOGIN = setting;
    const session = await openYtdlpSession({ url, bookId: randomUUID(), binaryPath: ytdlpRunOptions().binaryPath, userAddedLink });
    try {
      await expect(session.run(async () => { throw new Error(error); })).rejects.toThrow(error);
      expect(session.attempts).toBe(1);
      expect(session.args).not.toContain("--cookies-from-browser");
    } finally {
      await session.close();
    }
  });

  it("uses only the explicit Chrome profile for a requested TikTok retry", async () => {
    const binaryPath = ytdlpRunOptions().binaryPath;
    const bookId = randomUUID();
    const withChrome = (url: string) => openYtdlpSession({ url, bookId, binaryPath, useChromeProfile: true });
    process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = "Default";
    await expect(withChrome(TIKTOK_URL)).rejects.toThrow("configured Chrome profile");
    process.env.VIDEOBOOK_YTDLP_CHROME_PROFILE = dir;
    await expect(withChrome(TIKTOK_URL)).rejects.toThrow("configured Chrome profile");
    await writeFile(join(dir, "Preferences"), "{}");
    await expect(withChrome(OTHER_URL)).rejects.toThrow("TikTok URL");
    const regular = await openYtdlpSession({ url: TIKTOK_URL, bookId, binaryPath });
    expect(regular.args).not.toContain("--cookies-from-browser");
    await regular.close();
    const cookieFile = join(dir, "cookies.txt");
    await writeFile(cookieFile, "# Netscape HTTP Cookie File\n");
    process.env.VIDEOBOOK_YTDLP_COOKIES = cookieFile;
    const authenticated = await withChrome(TIKTOK_URL);
    expect(authenticated.args).toContain(`chrome:${dir}`);
    expect(authenticated.args).toContain("--cookies-from-browser");
    expect(authenticated.args).not.toContain("--cookies");
    await authenticated.close();
  });

  it("impersonates chrome and hands yt-dlp a private cookies copy for TikTok only", async () => {
    const ytdlp = await useFake();
    const cookies = join(dir, "cookies.txt");
    const jar = "# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\tsecret-session\n";
    await writeFile(cookies, jar);
    process.env.VIDEOBOOK_YTDLP_COOKIES = cookies;
    const output = join(dir, "original.mp4");

    const tiktok = await open(TIKTOK_URL);
    const copy = tiktok.args[3] ?? "";
    expect(tiktok.args).toEqual(["--impersonate", "chrome", "--cookies", copy]);
    expect(copy).not.toBe(cookies);
    expect(await fetchVideoInfo(ytdlp, TIKTOK_URL, tiktok)).toMatchObject({ title: "Rank one" });
    await downloadVideoFile(ytdlp, TIKTOK_URL, output, undefined, tiktok);
    await tiktok.close();

    const other = await open(OTHER_URL);
    expect(other.args).toEqual([]);
    await fetchVideoInfo(ytdlp, OTHER_URL, other);
    await downloadVideoFile(ytdlp, OTHER_URL, output, undefined, other);
    await other.close();

    const calls = await fakeCalls(dir);
    expect(calls.map((call) => call.step)).toEqual(["probe", "info", "download", "info", "download"]);
    const [, tiktokInfo, tiktokDownload, otherInfo, otherDownload] = calls;
    expect(tiktokInfo?.args.slice(-6)).toEqual(["--impersonate", "chrome", "--cookies", copy, "--", TIKTOK_URL]);
    expect(tiktokDownload?.args.slice(-9)).toEqual([
      "--merge-output-format", "mp4", "--no-playlist", "--impersonate", "chrome", "--cookies", copy, "--", TIKTOK_URL,
    ]);
    expect(otherInfo?.args.slice(0, 4)).toEqual(["--flat-playlist", "--js-runtime", "node", "--dump-single-json"]);
    expect(otherInfo?.args.slice(-4)).toEqual(["--progress", "--newline", "--", OTHER_URL]);
    expect(otherDownload?.args.slice(-7)).toEqual(["--progress", "--newline", "--merge-output-format", "mp4", "--no-playlist", "--", OTHER_URL]);
    const asOther = (args: readonly string[]) => withoutTikTokArgs(args).map((arg) => arg === TIKTOK_URL ? OTHER_URL : arg);
    expect(asOther(tiktokInfo?.args ?? [])).toEqual(otherInfo?.args);
    expect(asOther(tiktokDownload?.args ?? [])).toEqual(otherDownload?.args);

    expect(tiktokInfo?.cookies).toBe(jar);
    expect(tiktokDownload?.cookies).toBe(`${jar}# rewritten by yt-dlp\n`);
    expect(otherInfo?.cookies).toBeNull();
    expect(await readFile(cookies, "utf8")).toBe(jar);
    await expect(access(dirname(copy))).rejects.toThrow();
  });

  it("skips impersonation and cookies yt-dlp cannot use", async () => {
    await useFake({
      targets: IMPERSONATE_TARGETS.replace("Chrome-136      Macos-15     curl_cffi", "Chrome          -            curl_cffi (unavailable)"),
    });
    process.env.VIDEOBOOK_YTDLP_COOKIES = join(dir, "missing-cookies.txt");

    const session = await open(TIKTOK_URL);

    expect(session.args).toEqual([]);
  });

  it("retries transient TikTok failures with exponential backoff", async () => {
    const ytdlp = await useFake({ failures: { info: 2 } });
    const session = await open(TIKTOK_URL);

    await expect(fetchVideoInfo(ytdlp, TIKTOK_URL, session)).resolves.toMatchObject({ title: "Rank one" });

    expect(session.attempts).toBe(3);
    expect(await fakeCalls(dir, "info")).toHaveLength(3);
    expect(sleeps).toEqual([2_000, 4_000]);
  });

  it("gives up after three retries and keeps the block as the reason", async () => {
    const ytdlp = await useFake({ failures: { download: 9 } });
    const session = await open(TIKTOK_URL);

    const failed = await downloadVideoFile(ytdlp, TIKTOK_URL, join(dir, "original.mp4"), undefined, session)
      .then(() => null, (error: unknown) => error);

    expect(failed).toBeInstanceOf(Error);
    expect(classifyDownloadFailure((failed as Error).message)).toEqual({
      class: "forbidden",
      reason: "forbidden: 7430000000000000001: Unable to download webpage: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)",
      transient: true,
    });
    expect(session.attempts).toBe(4);
    expect(await fakeCalls(dir, "download")).toHaveLength(4);
    expect(sleeps).toEqual([2_000, 4_000, 8_000]);
  });

  it("never retries permanent TikTok failures or other hosts", async () => {
    const ytdlp = await useFake({ failures: { info: 9 }, error: "[TikTok] 7430000000000000001: Video not available, status code 10231" });
    const tiktok = await open(TIKTOK_URL);
    await expect(fetchVideoInfo(ytdlp, TIKTOK_URL, tiktok)).rejects.toThrow("Video not available, status code 10231");
    expect(tiktok.attempts).toBe(1);

    await useFake({ failures: { info: 9 } });
    const other = await open(OTHER_URL);
    await expect(fetchVideoInfo(ytdlp, OTHER_URL, other)).rejects.toThrow("HTTP Error 403: Forbidden");
    expect(other.attempts).toBe(1);

    expect(await fakeCalls(dir, "info")).toHaveLength(2);
    expect(sleeps).toEqual([]);
  });

  it("spaces TikTok downloads in one book by five seconds without delaying other books", async () => {
    await useFake();
    const book = randomUUID();

    await open(TIKTOK_URL, book);
    await open(TIKTOK_URL, book);
    expect(sleeps).toEqual([5_000]);
    await open(TIKTOK_URL, randomUUID());
    await open(OTHER_URL, book);
    expect(sleeps).toEqual([5_000]);
    await open(TIKTOK_URL, book);

    expect(sleeps).toEqual([5_000, 5_000]);
    expect(await fakeCalls(dir, "probe")).toHaveLength(1);
  });

  it("lets a stopped job give up its turn", async () => {
    configureDownloadClockForTests(null);
    await useFake();
    const book = randomUUID();
    await open(TIKTOK_URL, book);
    const stop = new AbortController();

    const waiting = openYtdlpSession({ url: TIKTOK_URL, bookId: book, binaryPath: fake, signal: stop.signal });
    stop.abort();

    await expect(waiting).rejects.toThrow(/abort/iu);
  });
});

describe("download_video job failure reasons", () => {
  const previousPath = process.env.VIDEOBOOK_YTDLP_PATH;
  let client: Client;
  let dir: string;
  let fakeDir: string;
  let engine: Engine;

  beforeAll(async () => {
    await queue.start();
  });

  afterAll(async () => {
    await queue.stop();
  }, testBudget(30_000));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-download-job-"));
    fakeDir = await mkdtemp(join(tmpdir(), "videobook-download-job-ytdlp-"));
    client = await createTestClient(dir);
    engine = createEngineForTest(dir);
    registerJobHandler("process_video", async () => ({ stubbed: true }));
    await client.callTool({ name: "create_project", arguments: { book_id: "download-book" } });
  });

  afterEach(async () => {
    restoreEnv("VIDEOBOOK_YTDLP_PATH", previousPath);
    await client?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    await rm(fakeDir, { recursive: true, force: true });
  });

  async function startDownload(): Promise<{ artifactId: string; jobId: string }> {
    const result = await client.callTool({ name: "download_video", arguments: { url: OTHER_URL, book_id: "download-book" } });
    const parsed = JSON.parse((result.content as Array<{ text: string }>)[0]?.text ?? "{}") as { artifact_id: string; job_id: string };
    return { artifactId: parsed.artifact_id, jobId: parsed.job_id };
  }

  it("records why a download failed so the cell can show it", async () => {
    process.env.VIDEOBOOK_YTDLP_PATH = await writeFakeYtdlp(fakeDir, { failures: { info: 1 }, error: "[generic] 1: Video unavailable" });
    const { artifactId, jobId } = await startDownload();

    await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(`Job ${jobId} failed: unavailable: 1: Video unavailable`);

    const recorded = await engine.metadata.artifacts.read<Record<string, unknown>>(artifactId, DOWNLOAD_FAILURE_METADATA_KEY);
    expect(recorded.ok && recorded.value).toMatchObject({
      class: "unavailable",
      reason: "unavailable: 1: Video unavailable",
      transient: false,
      attempts: 1,
      url: OTHER_URL,
    });
    const work = engine.jobs.artifactWork.read(artifactId);
    expect(work.ok && work.value?.meta.error?.message).toBe("unavailable: 1: Video unavailable");
    expect(await fakeCalls(fakeDir, "info")).toHaveLength(1);
  });

  it("clears the reason once a retried download succeeds and keeps today's arguments for other hosts", async () => {
    process.env.VIDEOBOOK_YTDLP_PATH = await writeFakeYtdlp(fakeDir, { failures: { info: 1 } });
    const { artifactId, jobId } = await startDownload();
    await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow("forbidden: 7430000000000000001: Unable to download webpage");
    expect(await fakeCalls(fakeDir, "info")).toHaveLength(1);

    const artifact = engine.artifacts.get(artifactId);
    if (!artifact.ok) throw new Error(artifact.error.message);
    const retryId = `download-retry-${artifactId}`;
    await queue.enqueue(retryId, {
      type: "download_video",
      url: OTHER_URL,
      outputPath: join(artifact.value.path, "original.mp4"),
      assetId: artifactId,
      assetDir: artifact.value.path,
      bookId: engine.book.get().bookId,
      exportVideos: false,
      full: true,
      sourcePrefix: "127.0.0.1",
    });
    await waitForJob(retryId, testBudget(60_000));

    expect((await engine.metadata.artifacts.read(artifactId, DOWNLOAD_FAILURE_METADATA_KEY)).ok).toBe(false);
    const info = (await fakeCalls(fakeDir, "info")).at(-1);
    const download = (await fakeCalls(fakeDir, "download")).at(-1);
    expect(info?.args.slice(0, 4)).toEqual(["--flat-playlist", "--js-runtime", "node", "--dump-single-json"]);
    expect(info?.args.slice(-4)).toEqual(["--progress", "--newline", "--", OTHER_URL]);
    expect(download?.args.slice(-7)).toEqual(["--progress", "--newline", "--merge-output-format", "mp4", "--no-playlist", "--", OTHER_URL]);
    expect(await fakeCalls(fakeDir, "probe")).toEqual([]);
  });

  it("stages the Open Graph thumbnail for videos and falls back to an image asset when yt-dlp finds no video", async () => {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    let baseUrl = "";
    const server = createServer((req, res) => {
      if (req.url === "/thumb.jpg") {
        res.writeHead(200, { "Content-Type": "image/jpeg" });
        res.end(jpegBytes);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head>
        <meta property="og:title" content="Sunset Walk (@creator) on X">
        <meta property="og:description" content="Golden hour &amp; waves">
        <meta property="og:image" content="${baseUrl}/thumb.jpg">
        <meta property="og:image:width" content="1200">
        <meta property="og:image:height" content="630">
      </head><body></body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    let resolveImagePayload: (payload: Record<string, unknown>) => void = () => undefined;
    const imagePayloadPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveImagePayload = resolve;
    });
    registerJobHandler("process_image", async (payload) => {
      resolveImagePayload(payload as Record<string, unknown>);
      return { stubbed: true };
    });

    try {
      process.env.VIDEOBOOK_YTDLP_PATH = await writeFakeYtdlp(fakeDir);
      const videoCall = await client.callTool({ name: "download_video", arguments: { url: `${baseUrl}/post/1`, book_id: "download-book" } });
      const videoParsed = JSON.parse((videoCall.content as Array<{ text: string }>)[0]?.text ?? "{}") as { artifact_id: string; job_id: string };
      await waitForJob(videoParsed.job_id, testBudget(60_000));

      const ogJson = await engine.files.read(videoParsed.artifact_id, ".opengraph.json");
      expect(ogJson.ok && JSON.parse(ogJson.value.toString("utf8"))).toMatchObject({
        ogTitle: "Sunset Walk (@creator) on X",
        ogDescription: "Golden hour & waves",
        ogImage: { url: `${baseUrl}/thumb.jpg`, width: "1200", height: "630" },
      });
      const promotedThumb = await engine.files.read(videoParsed.artifact_id, "original.jpg");
      expect(promotedThumb.ok && promotedThumb.value.equals(jpegBytes)).toBe(true);

      process.env.VIDEOBOOK_YTDLP_PATH = await writeFakeYtdlp(fakeDir, { failures: { info: 9 }, error: "[generic] 2: There is no video in this post" });
      const imageCall = await client.callTool({ name: "download_video", arguments: { url: `${baseUrl}/post/2`, book_id: "download-book" } });
      const imageParsed = JSON.parse((imageCall.content as Array<{ text: string }>)[0]?.text ?? "{}") as { artifact_id: string; job_id: string };
      const imagePayload = await imagePayloadPromise;
      await waitForJob(imageParsed.job_id, testBudget(60_000)).catch(() => undefined);

      const imageAssetId = String(imagePayload.assetId ?? "");
      expect(imageAssetId).not.toBe("");
      expect(imageAssetId).not.toBe(imageParsed.artifact_id);
      expect(engine.artifacts.get(imageParsed.artifact_id).ok).toBe(false);
      const createdImage = engine.artifacts.get(imageAssetId);
      expect(createdImage.ok && createdImage.value.kind).toBe("image");
      expect(createdImage.ok && createdImage.value.label).toBe("0 Sunset Walk");
      const fallbackImage = await engine.files.read(imageAssetId, "original.jpg");
      expect(fallbackImage.ok && fallbackImage.value.equals(jpegBytes)).toBe(true);
      const copiedOg = await engine.files.read(imageAssetId, ".opengraph.json");
      expect(copiedOg.ok).toBe(true);
      expect(imagePayload.provenance).toMatchObject({
        title: "Sunset Walk (@creator) on X",
        description: "Golden hour & waves",
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, testBudget(60_000));
});

describe("research downloads TikTok refuses with status code 10231", () => {
  const previousPath = process.env.VIDEOBOOK_YTDLP_PATH;
  const previousProxy = process.env.VIDEOBOOK_RESEARCH_PROXY;
  const POST_URL = "http://127.0.0.1:9/@creator/video/7430000000000000001";
  const REFUSED = "geo-blocked: 7430000000000000001: TikTok shows this post only in its home region (status code 10231, cross_border_violation)";
  let client: Client;
  let dir: string;
  let fakeDir: string;
  let engine: Engine;
  let sleeps: number[];
  let clock: number;
  let certificates: TestCertificates;
  let standIns: ExitStandIn[];

  beforeAll(async () => {
    await queue.start();
    certificates = await createTestCertificates("www.cloudflare.com");
  }, testBudget(30_000));

  afterAll(async () => {
    await queue.stop();
  }, testBudget(30_000));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "videobook-research-exit-"));
    fakeDir = await mkdtemp(join(tmpdir(), "videobook-research-exit-ytdlp-"));
    client = await createTestClient(dir);
    engine = createEngineForTest(dir);
    registerJobHandler("process_video", async () => ({ stubbed: true }));
    standIns = [];
    sleeps = [];
    clock = 1_000_000;
    configureClock();
    delete process.env.VIDEOBOOK_RESEARCH_PROXY;
  });

  afterEach(async () => {
    configureDownloadClockForTests(null);
    restoreEnv("VIDEOBOOK_YTDLP_PATH", previousPath);
    restoreEnv("VIDEOBOOK_RESEARCH_PROXY", previousProxy);
    await Promise.all(standIns.map((standIn) => standIn.close()));
    await client?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    await rm(fakeDir, { recursive: true, force: true });
  });

  async function listen(server: Server): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function configureClock(limits: { exitCheckTimeoutMs?: number; exitTryLimitMs?: number } = {}): void {
    configureDownloadClockForTests({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      exitCheckCa: certificates.ca,
      ...limits,
    });
  }

  async function standInProxy(answer: string | null): Promise<ExitStandIn> {
    const standIn = await startExitStandIn(certificates, answer === null ? { answer: "never" } : { answer: { country: answer } });
    standIns.push(standIn);
    return standIn;
  }

  async function closedPort(): Promise<string> {
    const server = createServer();
    const url = await listen(server);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return url;
  }

  async function useFake(config: FakeYtdlpConfig): Promise<void> {
    process.env.VIDEOBOOK_YTDLP_PATH = await writeFakeYtdlp(fakeDir, config);
  }

  async function startDownload(options: { research?: boolean; attempt?: boolean } = {}): Promise<{ artifactId: string; jobId: string }> {
    const created = await engine.artifacts.create("video", "#1 creator");
    if (!created.ok) throw new Error(created.error.message);
    const artifactId = created.value.artifactId;
    const jobId = `research-download-${artifactId}`;
    await queue.enqueue(jobId, {
      type: "download_video",
      bookId: engine.book.get().bookId,
      assetId: artifactId,
      assetDir: created.value.path,
      url: POST_URL,
      exportVideos: false,
      full: true,
      sourcePrefix: "tiktok",
      ...(options.research === false ? {} : { research: { rank: 1, videoId: "7430000000000000001", country: "TH", scheduleId: "th-daily" } }),
      ...(options.research === false || options.attempt === false ? {} : { researchAttempt: 1 }),
    });
    return { artifactId, jobId };
  }

  async function route(artifactId: string): Promise<Record<string, unknown> | null> {
    const recorded = await engine.metadata.artifacts.read<Record<string, unknown>>(artifactId, RESEARCH_ROUTE_METADATA_KEY);
    return recorded.ok ? recorded.value : null;
  }

  function queueJobId(artifactId: string): number {
    return engine.jobs.queue.list({ type: "download_video", artifactId })[0]!.id;
  }

  async function proxiedCalls(): Promise<FakeYtdlpCall[]> {
    return (await fakeCalls(fakeDir)).filter((call) => call.args.includes("--proxy"));
  }

  async function failure(artifactId: string): Promise<unknown> {
    const recorded = await engine.metadata.artifacts.read<Record<string, unknown>>(artifactId, DOWNLOAD_FAILURE_METADATA_KEY);
    if (!recorded.ok) return null;
    const { failedAt: _failedAt, ...rest } = recorded.value;
    return rest;
  }

  it("never passes --proxy and keeps today's failure text when VIDEOBOOK_RESEARCH_PROXY is unset", async () => {
    const proxy = await standInProxy("TH");
    await useFake({ refuse: "always" });
    const { artifactId, jobId } = await startDownload();

    await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${jobId} failed: ${REFUSED}`));

    expect((await fakeCalls(fakeDir)).map((call) => call.step)).toEqual(["info"]);
    expect(await proxiedCalls()).toEqual([]);
    expect(proxy.heads).toEqual([]);
    expect(await route(artifactId)).toBeNull();
    expect(await failure(artifactId)).toEqual({ class: "geo-blocked", reason: REFUSED, transient: false, attempts: 1, url: POST_URL });
    expect(sleeps).toEqual([]);

    process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
    const configured = await startDownload();
    await expect(waitForJob(configured.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${configured.jobId} failed: ${REFUSED}`));
    expect(proxy.heads).toHaveLength(1);
    expect((await proxiedCalls()).map((call) => call.step)).toEqual(["info"]);
  }, testBudget(90_000));

  it("delivers a refused pick through the exit when the check finds the schedule's country", async () => {
    const proxy = await standInProxy("TH");
    process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
    await useFake({ refuse: "direct" });
    const { artifactId, jobId } = await startDownload();

    await waitForJob(jobId, testBudget(60_000));

    expect(proxy.heads.map((head) => head.split("\r\n")[0])).toEqual(["CONNECT www.cloudflare.com:443 HTTP/1.1"]);
    expect(proxy.traces.map((trace) => [trace.method, trace.url, trace.headers.host])).toEqual([["GET", "/cdn-cgi/trace", "www.cloudflare.com"]]);
    const calls = await fakeCalls(fakeDir);
    expect(calls.map((call) => [call.step, call.args.includes("--proxy")])).toEqual([["info", false], ["info", true], ["download", true]]);
    const [directInfo, exitInfo, exitDownload] = calls;
    expect(exitInfo?.args).toEqual([...(directInfo?.args.slice(0, -2) ?? []), "--proxy", proxy.url, ...(directInfo?.args.slice(-2) ?? [])]);
    expect(exitDownload?.args.filter((arg) => arg === "--proxy")).toHaveLength(1);
    expect(await route(artifactId)).toEqual({
      jobId: queueJobId(artifactId),
      via: "exit",
      exit: { checkedAt: new Date(1_000_000).toISOString(), ok: true, country: "TH", tried: true },
    });
    expect(await failure(artifactId)).toBeNull();
    expect(engine.jobs.queue.list({ type: "download_video", artifactId })[0]?.state).toBe("done");
    expect(sleeps).toEqual([5_000]);
  }, testBudget(90_000));

  it("keeps today's failure without a try through the exit when the check gets no answer", async () => {
    process.env.VIDEOBOOK_RESEARCH_PROXY = await closedPort();
    await useFake({ refuse: "direct" });
    const refusedPort = await startDownload();
    const started = Date.now();

    await expect(waitForJob(refusedPort.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${refusedPort.jobId} failed: ${REFUSED}`));

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await proxiedCalls()).toEqual([]);
    expect(await route(refusedPort.artifactId)).toEqual({
      jobId: queueJobId(refusedPort.artifactId),
      via: "direct",
      exit: { checkedAt: new Date(1_000_000).toISOString(), ok: false, tried: false, reason: "no answer: ECONNREFUSED" },
    });
    expect(await failure(refusedPort.artifactId)).toEqual({ class: "geo-blocked", reason: REFUSED, transient: false, attempts: 1, url: POST_URL });
    expect(sleeps).toEqual([]);

    configureClock({ exitCheckTimeoutMs: 1_000 });
    const silent = await standInProxy(null);
    process.env.VIDEOBOOK_RESEARCH_PROXY = silent.url;
    const unanswered = await startDownload();

    await expect(waitForJob(unanswered.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${unanswered.jobId} failed: ${REFUSED}`));

    expect(silent.traces).toHaveLength(1);
    expect(await proxiedCalls()).toEqual([]);
    expect(await route(unanswered.artifactId)).toMatchObject({ via: "direct", exit: { ok: false, tried: false, reason: "no answer in 1 s" } });
    expect(sleeps).toEqual([]);
  }, testBudget(90_000));

  it("does not use an exit that leaves from another country and names that country", async () => {
    const proxy = await standInProxy("FI");
    process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
    await useFake({ refuse: "direct" });
    const { artifactId, jobId } = await startDownload();

    await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${jobId} failed: ${REFUSED}`));

    expect(proxy.heads).toHaveLength(1);
    expect(await proxiedCalls()).toEqual([]);
    expect(await route(artifactId)).toEqual({
      jobId: queueJobId(artifactId),
      via: "direct",
      exit: { checkedAt: new Date(1_000_000).toISOString(), ok: false, country: "FI", tried: false, reason: "the exit leaves from FI, wanted TH" },
    });
    expect(await failure(artifactId)).toEqual({ class: "geo-blocked", reason: REFUSED, transient: false, attempts: 1, url: POST_URL });
  }, testBudget(90_000));

  it("keeps today's failure when TikTok refuses the post through the exit as well", async () => {
    const proxy = await standInProxy("TH");
    process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
    await useFake({ refuse: "always" });
    const { artifactId, jobId } = await startDownload();

    await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${jobId} failed: ${REFUSED}`));

    const calls = await fakeCalls(fakeDir);
    expect(calls.map((call) => [call.step, call.args.includes("--proxy")])).toEqual([["info", false], ["info", true]]);
    expect(await route(artifactId)).toEqual({
      jobId: queueJobId(artifactId),
      via: "exit",
      exit: { checkedAt: new Date(1_000_000).toISOString(), ok: true, country: "TH", tried: true, reason: REFUSED },
    });
    expect(await failure(artifactId)).toEqual({ class: "geo-blocked", reason: REFUSED, transient: false, attempts: 1, url: POST_URL });
    expect(sleeps).toEqual([5_000]);
  }, testBudget(90_000));

  it("never uses the proxy for a 10231 refusal of other downloads or for research failures other than 10231", async () => {
    const proxy = await standInProxy("TH");
    process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
    await useFake({ refuse: "always" });
    const userLink = await startDownload({ research: false });
    await expect(waitForJob(userLink.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${userLink.jobId} failed: ${REFUSED}`));
    const remakeCandidate = await startDownload({ attempt: false });
    await expect(waitForJob(remakeCandidate.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${remakeCandidate.jobId} failed: ${REFUSED}`));

    await useFake({ failures: { info: 9 }, error: "[TikTok] 7430000000000000001: Video unavailable" });
    const unavailable = await startDownload();
    await expect(waitForJob(unavailable.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${unavailable.jobId} failed: unavailable: 7430000000000000001: Video unavailable`));

    await useFake({});
    const delivered = await startDownload();
    await waitForJob(delivered.jobId, testBudget(60_000));

    expect(proxy.heads).toEqual([]);
    expect(await proxiedCalls()).toEqual([]);
    expect(await route(userLink.artifactId)).toBeNull();
    expect(await route(remakeCandidate.artifactId)).toBeNull();
    expect(await route(unavailable.artifactId)).toEqual({ jobId: queueJobId(unavailable.artifactId), via: "direct" });
    expect(await route(delivered.artifactId)).toEqual({ jobId: queueJobId(delivered.artifactId), via: "direct" });
    expect(sleeps).toEqual([]);
  }, testBudget(120_000));

  describe("a link a person added that the site answers with a bot check", () => {
    const BOT_CHECKED = "login-required: jb2hghEJ_TM: Sign in to confirm you’re not a bot. This helps protect our community.";

    it("is delivered through the exit, whatever country it leaves from", async () => {
      const proxy = await standInProxy("FI");
      process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
      await useFake({ refuse: "direct", refusal: BOT_CHECK });
      const { artifactId, jobId } = await startDownload({ research: false });

      await waitForJob(jobId, testBudget(60_000));

      expect(proxy.heads.map((head) => head.split("\r\n")[0])).toEqual(["CONNECT www.cloudflare.com:443 HTTP/1.1"]);
      const calls = await fakeCalls(fakeDir);
      expect(calls.map((call) => [call.step, call.args.includes("--proxy")])).toEqual([["info", false], ["info", true], ["download", true]]);
      expect(calls[2]?.args.filter((arg) => arg === "--proxy")).toHaveLength(1);
      expect(await failure(artifactId)).toBeNull();
      expect(await route(artifactId)).toBeNull();
      expect(engine.jobs.queue.list({ type: "download_video", artifactId })[0]?.state).toBe("done");
      expect(sleeps).toEqual([]);
    }, testBudget(90_000));

    it("is delivered through the exit when the bot check comes with the video file", async () => {
      const proxy = await standInProxy("TH");
      process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
      await useFake({ refuse: "direct", refuseStep: "download", refusal: BOT_CHECK });
      const { artifactId, jobId } = await startDownload({ research: false });

      await waitForJob(jobId, testBudget(60_000));

      expect((await fakeCalls(fakeDir)).map((call) => [call.step, call.args.includes("--proxy")]))
        .toEqual([["info", false], ["download", false], ["info", true], ["download", true]]);
      expect(await failure(artifactId)).toBeNull();
    }, testBudget(90_000));

    it("queues a playlist's other entries once when the first entry is retried", async () => {
      const proxy = await standInProxy("TH");
      process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
      const entry = { ext: "mp4", vcodec: "h264", duration: 1 };
      await useFake({
        refuse: "direct",
        refuseStep: "download",
        refusal: BOT_CHECK,
        info: { _type: "playlist", title: "List", entries: [{ ...entry, title: "One" }, { ...entry, title: "Two" }] },
      });
      const { jobId } = await startDownload({ research: false });

      await waitForJob(jobId, testBudget(60_000));

      await expect.poll(() => engine.jobs.queue.list({ type: "download_video" }).map((job) => job.state), { timeout: testBudget(60_000) })
        .toEqual(["done", "done"]);
      expect((await proxiedCalls()).filter((call) => call.step === "download")).toHaveLength(2);
    }, testBudget(120_000));

    it("fails with the refusal and why the exit was not tried when the exit gives no answer", async () => {
      process.env.VIDEOBOOK_RESEARCH_PROXY = await closedPort();
      await useFake({ refuse: "direct", refusal: BOT_CHECK });
      const { artifactId, jobId } = await startDownload({ research: false });
      const reason = `${BOT_CHECKED} (not retried through the exit: no answer: ECONNREFUSED)`;

      await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${jobId} failed: ${reason}`));

      expect(await proxiedCalls()).toEqual([]);
      expect(await failure(artifactId)).toEqual({ class: "login-required", reason, transient: false, signInRequired: true, attempts: 1, url: POST_URL });
    }, testBudget(90_000));

    it("fails with what the site answered through the exit when it refuses there as well", async () => {
      const proxy = await standInProxy("TH");
      process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
      await useFake({ refuse: "always", refusal: BOT_CHECK });
      const { artifactId, jobId } = await startDownload({ research: false });
      const reason = `${BOT_CHECKED} (retried through the exit)`;

      await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${jobId} failed: ${reason}`));

      expect((await fakeCalls(fakeDir)).map((call) => [call.step, call.args.includes("--proxy")])).toEqual([["info", false], ["info", true]]);
      expect(await failure(artifactId)).toMatchObject({ class: "login-required", reason, attempts: 1 });
    }, testBudget(90_000));

    it("names the time limit when the exit delivers nothing in time", async () => {
      configureClock({ exitTryLimitMs: 500 });
      const proxy = await standInProxy("TH");
      process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
      await useFake({ refuse: "direct", refusal: BOT_CHECK, hangThroughProxy: true });
      const { jobId } = await startDownload({ research: false });

      await expect(waitForJob(jobId, testBudget(60_000))).rejects
        .toThrow(new Error(`Job ${jobId} failed: error: Failed to fetch video info: no result through the exit within 0.5 s`));
    }, testBudget(90_000));

    it("stays direct without a proxy setting, and for research downloads", async () => {
      const proxy = await standInProxy("TH");
      await useFake({ refuse: "always", refusal: BOT_CHECK });
      const unset = await startDownload({ research: false });
      await expect(waitForJob(unset.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${unset.jobId} failed: ${BOT_CHECKED}`));

      process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
      const ranked = await startDownload();
      await expect(waitForJob(ranked.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${ranked.jobId} failed: ${BOT_CHECKED}`));
      const remakeCandidate = await startDownload({ attempt: false });
      await expect(waitForJob(remakeCandidate.jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${remakeCandidate.jobId} failed: ${BOT_CHECKED}`));

      expect(proxy.heads).toEqual([]);
      expect(await proxiedCalls()).toEqual([]);
    }, testBudget(120_000));
  });

  it("stops the try through the exit at its time limit and keeps today's failure", async () => {
    configureClock({ exitTryLimitMs: 500 });
    const proxy = await standInProxy("TH");
    process.env.VIDEOBOOK_RESEARCH_PROXY = proxy.url;
    await useFake({ refuse: "direct", hangThroughProxy: true });
    const { artifactId, jobId } = await startDownload();

    await expect(waitForJob(jobId, testBudget(60_000))).rejects.toThrow(new Error(`Job ${jobId} failed: ${REFUSED}`));

    expect((await fakeCalls(fakeDir)).map((call) => [call.step, call.args.includes("--proxy")])).toEqual([["info", false], ["info", true]]);
    expect(await route(artifactId)).toMatchObject({
      via: "exit",
      exit: { ok: true, country: "TH", tried: true, reason: "error: Failed to fetch video info: no result through the exit within 0.5 s" },
    });
    expect(await failure(artifactId)).toEqual({ class: "geo-blocked", reason: REFUSED, transient: false, attempts: 1, url: POST_URL });
  }, testBudget(90_000));
});
