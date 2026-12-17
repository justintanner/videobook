import { resolve } from "node:path";
import { parseArgs } from "node:util";

export type LogLevelName = "silent" | "error" | "warn" | "info" | "debug";

export interface GlobalFlags {
  port?: number;
  library?: string;
  home?: string;
  logLevel?: LogLevelName;
}

export interface ServeFlags extends GlobalFlags {
  ui: boolean;
  open: boolean;
}

export interface RunFlags extends GlobalFlags {
  wait: boolean;
  timeoutSeconds: number;
  out?: string;
}

export type FileArgEncoding = "text" | "base64";

export interface FileArg {
  key: string;
  path: string;
  encoding: FileArgEncoding;
}

export interface DoctorFlags extends GlobalFlags {
  json: boolean;
}

export interface SetupFlags extends GlobalFlags {
  vault?: string;
  token?: string;
  verify: boolean;
  remove: boolean;
}

export interface ConfigFlags extends GlobalFlags {
  json: boolean;
}

export interface HarFlags extends GlobalFlags {
  out?: string;
  since?: string;
  failures: boolean;
  providers: string[];
  json: boolean;
}

export interface BookArchiveFlags extends GlobalFlags {
  out?: string;
  json: boolean;
}

export type ConfigAction = "list" | "get" | "set" | "unset";

export type HarAction = "list" | "export";

export type ParsedCli =
  | { command: "serve"; flags: ServeFlags }
  | { command: "mcp"; flags: GlobalFlags }
  | { command: "run"; flags: RunFlags; tool: string; toolArgs: Record<string, unknown>; fileArgs: FileArg[] }
  | { command: "tools"; flags: GlobalFlags }
  | { command: "gc-books"; flags: GlobalFlags }
  | { command: "doctor"; flags: DoctorFlags }
  | { command: "setup"; target: "1password"; flags: SetupFlags }
  | { command: "config"; action: ConfigAction; key: string | null; value: string | null; flags: ConfigFlags }
  | { command: "har"; action: HarAction; flags: HarFlags }
  | { command: "export-book" | "import-book"; reference: string; flags: BookArchiveFlags }
  | { command: "version" }
  | { command: "help" };

export type CommandName = Exclude<ParsedCli["command"], "version" | "help">;

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

type OptionSpec = { type: "string" | "boolean"; short?: string; multiple?: boolean };

const LOG_LEVELS: ReadonlySet<string> = new Set(["silent", "error", "warn", "info", "debug"]);
const COMMANDS: ReadonlySet<string> = new Set(["serve", "mcp", "run", "tools", "gc-books", "doctor", "setup", "config", "har", "export-book", "import-book", "version", "help"]);
const CONFIG_ACTIONS: ReadonlySet<string> = new Set(["list", "get", "set", "unset"]);
const HAR_ACTIONS: ReadonlySet<string> = new Set(["list", "export"]);
const POSITIONAL_COMMANDS: ReadonlySet<string> = new Set(["run", "setup", "config", "har", "export-book", "import-book"]);
const DEFAULT_RUN_TIMEOUT_SECONDS = 600;

const GLOBAL_OPTIONS: Record<string, OptionSpec> = {
  port: { type: "string" },
  library: { type: "string" },
  home: { type: "string" },
  "log-level": { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};

const COMMAND_OPTIONS: Record<CommandName, Record<string, OptionSpec>> = {
  serve: { headless: { type: "boolean" }, "no-ui": { type: "boolean" }, open: { type: "boolean" } },
  mcp: {},
  run: {
    wait: { type: "boolean" },
    "no-wait": { type: "boolean" },
    timeout: { type: "string" },
    file: { type: "string", multiple: true },
    base64: { type: "string", multiple: true },
    out: { type: "string" },
  },
  tools: {},
  "gc-books": {},
  doctor: { json: { type: "boolean" } },
  setup: { "op-vault": { type: "string" }, "op-token": { type: "string" }, "no-verify": { type: "boolean" }, remove: { type: "boolean" } },
  config: { json: { type: "boolean" } },
  har: { out: { type: "string" }, since: { type: "string" }, failures: { type: "boolean" }, provider: { type: "string" }, json: { type: "boolean" } },
  "export-book": { out: { type: "string" }, json: { type: "boolean" } },
  "import-book": { json: { type: "boolean" } },
};

type ParsedValue = string | boolean | string[] | undefined;
type ParsedValues = Record<string, ParsedValue>;

function splitCommand(argv: string[]): { command: string; rest: string[] } {
  const [first, ...rest] = argv;
  if (first === undefined || first.startsWith("-")) return { command: "serve", rest: argv };
  if (!COMMANDS.has(first)) throw new CliUsageError(`Unknown command "${first}".`);
  return { command: first, rest };
}

function parsePort(raw: ParsedValue): number | undefined {
  if (typeof raw !== "string") return undefined;
  const port = Number(raw);
  if (!/^\d+$/u.test(raw) || port > 65535) throw new CliUsageError(`--port must be an integer from 0 to 65535, got "${raw}".`);
  return port;
}

function parseLogLevel(raw: ParsedValue): LogLevelName | undefined {
  if (typeof raw !== "string") return undefined;
  if (!LOG_LEVELS.has(raw)) throw new CliUsageError(`--log-level must be one of silent, error, warn, info, debug; got "${raw}".`);
  return raw as LogLevelName;
}

function parseTimeout(raw: ParsedValue): number {
  if (typeof raw !== "string") return DEFAULT_RUN_TIMEOUT_SECONDS;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new CliUsageError(`--timeout must be a positive number of seconds, got "${raw}".`);
  return seconds;
}

function stringValue(raw: ParsedValue): string | undefined {
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

function globalFlags(values: ParsedValues): GlobalFlags {
  const flags: GlobalFlags = {};
  const port = parsePort(values.port);
  const library = stringValue(values.library);
  const home = stringValue(values.home);
  const logLevel = parseLogLevel(values["log-level"]);
  if (port !== undefined) flags.port = port;
  if (library !== undefined) flags.library = library;
  if (home !== undefined) flags.home = home;
  if (logLevel !== undefined) flags.logLevel = logLevel;
  return flags;
}

export function parseArgValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function parseToolArgs(pairs: string[]): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new CliUsageError(`Invalid tool argument "${pair}". Use key=value.`);
    args[pair.slice(0, eq)] = parseArgValue(pair.slice(eq + 1));
  }
  return args;
}

function fileArgsFrom(raw: ParsedValue, flag: string, encoding: FileArgEncoding): FileArg[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((pair) => {
    const eq = pair.indexOf("=");
    if (eq <= 0 || eq === pair.length - 1) throw new CliUsageError(`Invalid --${flag} "${pair}". Use --${flag} key=path.`);
    return { key: pair.slice(0, eq), path: pair.slice(eq + 1), encoding };
  });
}

function runFileArgs(values: ParsedValues, toolArgs: Record<string, unknown>): FileArg[] {
  const fileArgs = [...fileArgsFrom(values.file, "file", "text"), ...fileArgsFrom(values.base64, "base64", "base64")];
  const seen = new Set(Object.keys(toolArgs));
  for (const { key } of fileArgs) {
    if (seen.has(key)) throw new CliUsageError(`The argument "${key}" is given more than once. Give it as key=value, --file or --base64, once.`);
    seen.add(key);
  }
  return fileArgs;
}

function parseCommandArgs(command: CommandName, rest: string[]): { values: ParsedValues; positionals: string[] } {
  try {
    const parsed = parseArgs({
      args: rest,
      options: { ...GLOBAL_OPTIONS, ...COMMAND_OPTIONS[command] },
      allowPositionals: POSITIONAL_COMMANDS.has(command),
      strict: true,
    });
    return { values: parsed.values as ParsedValues, positionals: parsed.positionals };
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
}

function buildSetup(values: ParsedValues, positionals: string[], flags: GlobalFlags): ParsedCli {
  const [target, ...extra] = positionals;
  if (target !== "1password" || extra.length > 0) throw new CliUsageError("setup needs a target: videobook setup 1password --op-vault <vault> [--op-token env:OP_SERVICE_ACCOUNT_TOKEN]");
  const vault = stringValue(values["op-vault"]);
  const token = stringValue(values["op-token"]);
  return {
    command: "setup",
    target,
    flags: {
      ...flags,
      ...(vault === undefined ? {} : { vault }),
      ...(token === undefined ? {} : { token }),
      verify: values["no-verify"] !== true,
      remove: values.remove === true,
    },
  };
}

function buildConfig(values: ParsedValues, positionals: string[], flags: GlobalFlags): ParsedCli {
  const [action = "list", key, value, ...extra] = positionals;
  if (!CONFIG_ACTIONS.has(action)) throw new CliUsageError(`Unknown config action "${action}". Use list, get, set or unset.`);
  const needsKey = action !== "list";
  const needsValue = action === "set";
  const expected = 1 + (needsKey ? 1 : 0) + (needsValue ? 1 : 0);
  if (positionals.length > Math.max(expected, 1) || extra.length > 0 || (needsKey && !key) || (needsValue && value === undefined)) {
    throw new CliUsageError("Usage: videobook config list | get <KEY> | set <KEY> <VALUE> | unset <KEY>");
  }
  return {
    command: "config",
    action: action as ConfigAction,
    key: key ?? null,
    value: value ?? null,
    flags: { ...flags, json: values.json === true },
  };
}

function buildHar(values: ParsedValues, positionals: string[], flags: GlobalFlags): ParsedCli {
  const [action, ...extra] = positionals;
  if (!action || !HAR_ACTIONS.has(action) || extra.length > 0) {
    throw new CliUsageError("Usage: videobook har list [--since <date>] [--failures] [--provider <p>] [--json] | har export --out <dir|file.tar.gz> [--since <date>] [--failures] [--provider <p>]");
  }
  const out = stringValue(values.out);
  if (action === "export" && out === undefined) throw new CliUsageError("har export needs --out <dir|file.tar.gz>");
  if (action === "list" && out !== undefined) throw new CliUsageError("--out applies to har export only");
  const since = stringValue(values.since);
  if (since !== undefined && !Number.isFinite(Date.parse(since))) throw new CliUsageError(`--since needs an ISO date or time, got "${since}".`);
  const providers = typeof values.provider === "string"
    ? values.provider.split(",").map((provider) => provider.trim()).filter(Boolean)
    : [];
  return {
    command: "har",
    action: action as HarAction,
    flags: {
      ...flags,
      ...(out === undefined ? {} : { out }),
      ...(since === undefined ? {} : { since }),
      failures: values.failures === true,
      providers,
      json: values.json === true,
    },
  };
}

function buildCommand(command: CommandName, values: ParsedValues, positionals: string[]): ParsedCli {
  const flags = globalFlags(values);
  switch (command) {
    case "export-book":
    case "import-book": {
      const [reference, ...extra] = positionals;
      const out = stringValue(values.out);
      if (!reference || extra.length > 0 || (command === "export-book" && !out)) {
        throw new CliUsageError(command === "export-book"
          ? "Usage: videobook export-book <name-or-id> --out <archive.tar.gz> [--json]"
          : "Usage: videobook import-book <archive.tar.gz> [--json]");
      }
      return { command, reference, flags: { ...flags, ...(out ? { out } : {}), json: values.json === true } };
    }
    case "serve":
      return { command, flags: { ...flags, ui: values.headless !== true && values["no-ui"] !== true, open: values.open === true } };
    case "run": {
      const [tool, ...pairs] = positionals;
      if (!tool) throw new CliUsageError("run needs a tool name, for example: videobook run list_books");
      const toolArgs = parseToolArgs(pairs);
      const out = stringValue(values.out);
      return {
        command,
        tool,
        toolArgs,
        fileArgs: runFileArgs(values, toolArgs),
        flags: { ...flags, wait: values["no-wait"] !== true, timeoutSeconds: parseTimeout(values.timeout), ...(out === undefined ? {} : { out }) },
      };
    }
    case "doctor":
      return { command, flags: { ...flags, json: values.json === true } };
    case "setup":
      return buildSetup(values, positionals, flags);
    case "config":
      return buildConfig(values, positionals, flags);
    case "har":
      return buildHar(values, positionals, flags);
    default:
      return { command, flags };
  }
}

export function parseCli(argv: string[]): ParsedCli {
  const { command, rest } = splitCommand(argv);
  if (command === "help") return { command: "help" };
  if (command === "version") return { command: "version" };
  const name = command as CommandName;
  const { values, positionals } = parseCommandArgs(name, rest);
  if (values.help === true) return { command: "help" };
  if (values.version === true) return { command: "version" };
  return buildCommand(name, values, positionals);
}

const HOME_DERIVED_ENV = ["VIDEOBOOK_LIBRARY_DIR", "VIDEOBOOK_APP_STATE_PATH", "VIDEOBOOK_ENV_PATH"] as const;

function applyHome(home: string, env: NodeJS.ProcessEnv, cwd: string): void {
  env.VIDEOBOOK_HOME = resolve(cwd, home);
  for (const name of HOME_DERIVED_ENV) delete env[name];
}

export function applyFlagsToEnv(flags: GlobalFlags, env: NodeJS.ProcessEnv, cwd: string): void {
  if (flags.home !== undefined) applyHome(flags.home, env, cwd);
  if (flags.library !== undefined) env.VIDEOBOOK_LIBRARY_DIR = resolve(cwd, flags.library);
  if (flags.port !== undefined) env.PORT = String(flags.port);
  if (flags.logLevel !== undefined) env.VIDEOBOOK_LOG_LEVEL = flags.logLevel;
}

export function resolvePort(env: NodeJS.ProcessEnv): number {
  const raw = env.PORT?.trim();
  const port = raw ? Number(raw) : 3001;
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 3001;
}

export function helpText(): string {
  return [
    "Usage: videobook [command] [options]",
    "",
    "Commands:",
    "  serve              Run the MCP server with the web UI (default)",
    "  mcp                Serve MCP over stdio for agent hosts such as Claude Code",
    "  run <tool> [k=v]   Call one MCP tool and print its result",
    "  tools              List the MCP tools and their parameters",
    "  gc-books           Reclaim catalog storage in every book",
    "  export-book <book> Export an idle book with history and media (--out <archive.tar.gz>)",
    "  import-book <file> Import a portable book archive; imported schedules start paused",
    "  doctor             Check Node, media binaries, native modules and keys",
    "  config [action]    list | get <KEY> | set <KEY> <VALUE> | unset <KEY> in the data-home .env",
    "  har list           List provider HAR captures, newest first",
    "  har export         Copy scrub-checked captures and a manifest to share with apicity (--out)",
    "  setup 1password    Read keys from a 1Password vault (--op-vault, --op-token)",
    "  version            Print versions",
    "  help               Print this help",
    "",
    "Options:",
    "  --port <n>         HTTP port on 127.0.0.1 (default 3001, or PORT)",
    "  --library <dir>    Book library directory (default <data home>/books)",
    "  --home <dir>       Data home (default ~/.videobook, or VIDEOBOOK_HOME)",
    "  --log-level <l>    silent, error, warn, info or debug",
    "  --headless         serve: MCP and API only, no web UI (alias --no-ui)",
    "  --open             serve: open the web UI in a browser",
    "  --no-wait          run: do not wait for queued jobs",
    "  --timeout <s>      run: seconds to wait for jobs (default 600)",
    "  --file <k=path>    run: read argument k from a file, as JSON when it parses, else as text",
    "  --base64 <k=path>  run: read argument k from a file as base64, for example upload_file data",
    "  --json             Print machine-readable doctor, config, har or book archive results",
    "  --out <path>       export-book: archive file; har export: directory or .tar.gz/.tgz; run: where to save a picture a tool returns",
    "  --since <date>     har: only calls at or after this ISO date or time",
    "  --failures         har: only failed calls",
    "  --provider <p>     har: only these providers, comma separated",
    "  --op-vault <name>  setup 1password: vault whose items are named after the keys",
    "  --op-token <tok>   setup 1password: service-account token, best as env:VAR",
    "  --no-verify        setup 1password: skip the op item list check",
    "  --remove           setup 1password: remove the saved 1Password settings",
    "  -v, --version      Print versions",
    "  -h, --help         Print this help",
    "",
    "Agent hosts:  claude mcp add videobook -- videobook mcp",
    "",
  ].join("\n");
}
