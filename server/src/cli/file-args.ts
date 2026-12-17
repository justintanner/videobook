import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgValue, type FileArg } from "./args.js";

function reasonOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") return "no such file";
  if (code === "EISDIR") return "it is a directory";
  if (code === "EACCES") return "permission denied";
  return error instanceof Error ? error.message : String(error);
}

async function fileValue(arg: FileArg, cwd: string): Promise<unknown> {
  const path = resolve(cwd, arg.path);
  try {
    const bytes = await readFile(path);
    if (arg.encoding === "base64") return bytes.toString("base64");
    return parseArgValue(bytes.toString("utf8").replace(/\r?\n$/u, ""));
  } catch (error) {
    throw new Error(`Cannot read ${path} for the argument "${arg.key}": ${reasonOf(error)}`);
  }
}

export async function readFileArgs(fileArgs: readonly FileArg[], cwd: string): Promise<Record<string, unknown>> {
  const entries = await Promise.all(fileArgs.map(async (arg) => [arg.key, await fileValue(arg, cwd)] as const));
  return Object.fromEntries(entries);
}
