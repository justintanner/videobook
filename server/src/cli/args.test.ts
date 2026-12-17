import { describe, expect, it } from "vitest";
import { CliUsageError, applyFlagsToEnv, helpText, parseCli, parseToolArgs, resolvePort } from "./args.js";

describe("parseCli", () => {
  it("parses portable book commands and requires an export destination", () => {
    expect(parseCli(["export-book", "pig", "--out", "pig.tar.gz", "--json", "--library", "books"]))
      .toEqual({ command: "export-book", reference: "pig", flags: { library: "books", out: "pig.tar.gz", json: true } });
    expect(parseCli(["import-book", "pig.tar.gz"]))
      .toEqual({ command: "import-book", reference: "pig.tar.gz", flags: { json: false } });
    for (const args of [["export-book", "pig"], ["import-book"], ["import-book", "a", "b"]]) {
      expect(() => parseCli(args)).toThrow(CliUsageError);
    }
  });
  it("defaults to serve with the web UI", () => {
    expect(parseCli([])).toEqual({ command: "serve", flags: { ui: true, open: false } });
    expect(parseCli(["--port", "4000", "--open"])).toEqual({ command: "serve", flags: { port: 4000, ui: true, open: true } });
  });

  it("turns the UI off with --headless or --no-ui", () => {
    expect(parseCli(["serve", "--headless"])).toMatchObject({ command: "serve", flags: { ui: false } });
    expect(parseCli(["serve", "--no-ui"])).toMatchObject({ command: "serve", flags: { ui: false } });
  });

  it("parses the shared flags for every command", () => {
    expect(parseCli(["mcp", "--library", "lib", "--home", "h", "--log-level", "warn", "--port", "0"]))
      .toEqual({ command: "mcp", flags: { port: 0, library: "lib", home: "h", logLevel: "warn" } });
    expect(parseCli(["tools"])).toEqual({ command: "tools", flags: {} });
    expect(parseCli(["gc-books"])).toEqual({ command: "gc-books", flags: {} });
    expect(parseCli(["doctor", "--json"])).toEqual({ command: "doctor", flags: { json: true } });
  });

  it("parses run with JSON-aware tool arguments and waits by default", () => {
    expect(parseCli(["run", "create_book", "name=demo", "count=3", "tags=[\"a\"]"])).toEqual({
      command: "run",
      tool: "create_book",
      toolArgs: { name: "demo", count: 3, tags: ["a"] },
      fileArgs: [],
      flags: { wait: true, timeoutSeconds: 600 },
    });
    expect(parseCli(["run", "list_books", "--no-wait", "--timeout", "30"]))
      .toMatchObject({ command: "run", tool: "list_books", flags: { wait: false, timeoutSeconds: 30 } });
  });

  it("takes run arguments from files, as text or base64, and a place for a returned picture", () => {
    expect(parseCli([
      "run", "upload_file", "book_id=b1", "filename=liz.jpg",
      "--base64", "data=./liz.jpg", "--file", "notes=notes.txt", "--file", "document=/tmp/a=b.json", "--out", "sheet.jpg",
    ])).toEqual({
      command: "run",
      tool: "upload_file",
      toolArgs: { book_id: "b1", filename: "liz.jpg" },
      fileArgs: [
        { key: "notes", path: "notes.txt", encoding: "text" },
        { key: "document", path: "/tmp/a=b.json", encoding: "text" },
        { key: "data", path: "./liz.jpg", encoding: "base64" },
      ],
      flags: { wait: true, timeoutSeconds: 600, out: "sheet.jpg" },
    });
    expect(parseCli(["run", "contact_sheet", "asset_id=@a1"])).toMatchObject({ toolArgs: { asset_id: "@a1" }, fileArgs: [] });
  });

  it.each([
    [["run", "upload_file", "--base64", "data"], 'Invalid --base64 "data". Use --base64 key=path.'],
    [["run", "upload_file", "--file", "=x.json"], 'Invalid --file "=x.json". Use --file key=path.'],
    [["run", "upload_file", "--file", "document="], 'Invalid --file "document=". Use --file key=path.'],
    [["run", "upload_file", "data=abc", "--base64", "data=x.jpg"], 'The argument "data" is given more than once'],
    [["run", "video_graphics", "--file", "document=a.json", "--base64", "document=a.json"], 'The argument "document" is given more than once'],
    [["tools", "--file", "a=b"], "Unknown option '--file'"],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCli(argv)).toThrow(CliUsageError);
    expect(() => parseCli(argv)).toThrow(message);
  });

  it("parses setup 1password with its vault and token flags", () => {
    expect(parseCli(["setup", "1password", "--op-vault", "Apicity", "--op-token", "env:OP_SERVICE_ACCOUNT_TOKEN", "--home", "h"])).toEqual({
      command: "setup",
      target: "1password",
      flags: { home: "h", vault: "Apicity", token: "env:OP_SERVICE_ACCOUNT_TOKEN", verify: true, remove: false },
    });
    expect(parseCli(["setup", "1password", "--no-verify", "--remove"]))
      .toEqual({ command: "setup", target: "1password", flags: { verify: false, remove: true } });
  });

  it("parses config actions and defaults to list", () => {
    expect(parseCli(["config"])).toEqual({ command: "config", action: "list", key: null, value: null, flags: { json: false } });
    expect(parseCli(["config", "list", "--json"])).toEqual({ command: "config", action: "list", key: null, value: null, flags: { json: true } });
    expect(parseCli(["config", "get", "FAL_API_KEY"])).toMatchObject({ action: "get", key: "FAL_API_KEY", value: null });
    expect(parseCli(["config", "set", "FAL_API_KEY", "op://Apicity/FAL_API_KEY/password"]))
      .toMatchObject({ action: "set", key: "FAL_API_KEY", value: "op://Apicity/FAL_API_KEY/password" });
    expect(parseCli(["config", "set", "KIE_API_KEY", "--", "-starts-with-a-dash"])).toMatchObject({ action: "set", value: "-starts-with-a-dash" });
    expect(parseCli(["config", "unset", "FAL_API_KEY"])).toMatchObject({ action: "unset", key: "FAL_API_KEY", value: null });
  });

  it("parses har list and export filters", () => {
    expect(parseCli(["har", "list"])).toEqual({ command: "har", action: "list", flags: { failures: false, providers: [], json: false } });
    expect(parseCli(["har", "export", "--out", "captures.tar.gz", "--since", "2026-10-01", "--failures", "--provider", "kie, fal", "--home", "/tmp/vb"]))
      .toEqual({
        command: "har",
        action: "export",
        flags: { home: "/tmp/vb", out: "captures.tar.gz", since: "2026-10-01", failures: true, providers: ["kie", "fal"], json: false },
      });
    expect(() => parseCli(["har"])).toThrow("Usage: videobook har");
    expect(() => parseCli(["har", "prune"])).toThrow("Usage: videobook har");
    expect(() => parseCli(["har", "list", "extra"])).toThrow("Usage: videobook har");
    expect(() => parseCli(["har", "export"])).toThrow("har export needs --out");
    expect(() => parseCli(["har", "list", "--out", "x"])).toThrow("--out applies to har export only");
    expect(() => parseCli(["har", "list", "--since", "yesterday"])).toThrow("--since needs an ISO date or time");
  });

  it("answers help and version from any position", () => {
    expect(parseCli(["help"])).toEqual({ command: "help" });
    expect(parseCli(["--help"])).toEqual({ command: "help" });
    expect(parseCli(["serve", "-h"])).toEqual({ command: "help" });
    expect(parseCli(["-v"])).toEqual({ command: "version" });
    expect(parseCli(["version"])).toEqual({ command: "version" });
  });

  it("rejects unknown commands, flags, stray arguments and bad values", () => {
    expect(() => parseCli(["launch"])).toThrow(CliUsageError);
    expect(() => parseCli(["serve", "--wat"])).toThrow(CliUsageError);
    expect(() => parseCli(["serve", "extra"])).toThrow(CliUsageError);
    expect(() => parseCli(["doctor", "--headless"])).toThrow(CliUsageError);
    expect(() => parseCli(["--port", "70000"])).toThrow("--port must be an integer");
    expect(() => parseCli(["--port", "abc"])).toThrow(CliUsageError);
    expect(() => parseCli(["--log-level", "loud"])).toThrow("--log-level must be one of");
    expect(() => parseCli(["run"])).toThrow("run needs a tool name");
    expect(() => parseCli(["run", "x", "--timeout", "0"])).toThrow("--timeout must be a positive number");
    expect(() => parseCli(["setup"])).toThrow("setup needs a target");
    expect(() => parseCli(["setup", "vault"])).toThrow("setup needs a target");
    expect(() => parseCli(["setup", "1password", "extra"])).toThrow("setup needs a target");
    expect(() => parseCli(["config", "frob"])).toThrow("Unknown config action");
    expect(() => parseCli(["config", "list", "extra"])).toThrow("Usage: videobook config");
    expect(() => parseCli(["config", "get"])).toThrow("Usage: videobook config");
    expect(() => parseCli(["config", "set", "KIE_API_KEY"])).toThrow("Usage: videobook config");
    expect(() => parseCli(["config", "unset", "KIE_API_KEY", "extra"])).toThrow("Usage: videobook config");
    expect(() => parseCli(["config", "--op-vault", "x"])).toThrow(CliUsageError);
  });
});

describe("parseToolArgs", () => {
  it("splits on the first = and keeps non-JSON values as strings", () => {
    expect(parseToolArgs(["prompt=a=b", "flag=true", "name=hello world"]))
      .toEqual({ prompt: "a=b", flag: true, name: "hello world" });
  });

  it("rejects pairs without a key", () => {
    expect(() => parseToolArgs(["=x"])).toThrow(CliUsageError);
    expect(() => parseToolArgs(["novalue"])).toThrow(CliUsageError);
  });
});

describe("applyFlagsToEnv", () => {
  it("writes absolute paths, the port and the log level", () => {
    const env: NodeJS.ProcessEnv = {};
    applyFlagsToEnv({ port: 4100, library: "lib", home: "/data/home", logLevel: "debug" }, env, "/work");
    expect(env).toEqual({ PORT: "4100", VIDEOBOOK_LIBRARY_DIR: "/work/lib", VIDEOBOOK_HOME: "/data/home", VIDEOBOOK_LOG_LEVEL: "debug" });
  });

  it("lets --home replace data paths inherited from the shell", () => {
    const env: NodeJS.ProcessEnv = {
      VIDEOBOOK_LIBRARY_DIR: "/shell/books",
      VIDEOBOOK_APP_STATE_PATH: "/shell/state.json",
      VIDEOBOOK_ENV_PATH: "/shell/.env",
      OTHER: "kept",
    };
    applyFlagsToEnv({ home: "home" }, env, "/work");
    expect(env).toEqual({ VIDEOBOOK_HOME: "/work/home", OTHER: "kept" });
  });

  it("keeps an explicit --library next to --home", () => {
    const env: NodeJS.ProcessEnv = { VIDEOBOOK_LIBRARY_DIR: "/shell/books" };
    applyFlagsToEnv({ home: "/h", library: "/l" }, env, "/work");
    expect(env).toEqual({ VIDEOBOOK_HOME: "/h", VIDEOBOOK_LIBRARY_DIR: "/l" });
  });

  it("leaves the environment alone without flags", () => {
    const env: NodeJS.ProcessEnv = { PORT: "5000", VIDEOBOOK_LIBRARY_DIR: "/shell/books" };
    applyFlagsToEnv({}, env, "/work");
    expect(env).toEqual({ PORT: "5000", VIDEOBOOK_LIBRARY_DIR: "/shell/books" });
  });
});

describe("resolvePort", () => {
  it("uses a valid PORT and 3001 otherwise", () => {
    expect(resolvePort({})).toBe(3001);
    expect(resolvePort({ PORT: "4123" })).toBe(4123);
    expect(resolvePort({ PORT: "0" })).toBe(0);
    expect(resolvePort({ PORT: "nope" })).toBe(3001);
  });
});

describe("helpText", () => {
  it("documents every command and the agent setup line", () => {
    const text = helpText();
    for (const command of ["serve", "mcp", "run", "tools", "gc-books", "doctor", "config", "har list", "har export", "setup 1password", "version", "help"]) {
      expect(text).toContain(`  ${command}`);
    }
    expect(text).toContain("claude mcp add videobook -- videobook mcp");
  });
});
