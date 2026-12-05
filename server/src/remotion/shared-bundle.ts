import { fileURLToPath } from "node:url";
import { dirname, extname, join } from "node:path";

const MODULE_PATH = fileURLToPath(import.meta.url);
const REMOTION_DIR = dirname(MODULE_PATH);
const REMOTION_ENTRY = join(
  REMOTION_DIR,
  extname(MODULE_PATH) === ".js" ? "index.js" : "index.tsx",
);
const REMOTION_PUBLIC_DIR = join(REMOTION_DIR, "public");

let bundlePromise: Promise<string> | null = null;

async function buildSharedBundle(): Promise<string> {
  const { bundle } = await import("@remotion/bundler");
  return bundle({
    entryPoint: REMOTION_ENTRY,
    publicDir: REMOTION_PUBLIC_DIR,
    webpackOverride: (config) => ({
      ...config,
      resolve: {
        ...config.resolve,
        extensions: [".tsx", ".ts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
        extensionAlias: {
          ".js": [".tsx", ".ts", ".js"],
        },
      },
    }),
  });
}

export function getSharedBundleLocation(): Promise<string> {
  bundlePromise ??= buildSharedBundle().catch((err) => {
    bundlePromise = null;
    throw err;
  });

  return bundlePromise;
}
