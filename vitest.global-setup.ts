import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TestProject } from "vitest/node";

export default async function setupDoltNativeTestStorage(project: TestProject): Promise<() => Promise<void>> {
  const existing = process.env.VIDEOBOOK_TEST_ROOT;
  if (existing) await mkdir(existing, { recursive: true });
  const runDir = await mkdtemp(join(existing || tmpdir(), "videobook-vitest-"));
  const rootDir = existing || runDir;
  const uiDir = join(runDir, "browser-ui");
  process.env.VIDEOBOOK_TEST_ROOT = rootDir;
  process.env.VIDEOBOOK_TEST_CATALOG_TEMPLATE = join(runDir, "catalog-template");
  if (!project.config.watch && project.vitest.state.getPaths().length === 1) {
    delete process.env.VIDEOBOOK_TEST_UI_DIR;
    process.env.VIDEOBOOK_VITE_CACHE_DIR = join(runDir, "vite-cache");
    process.env.VIDEOBOOK_VITE_HMR = "0";
  } else {
    process.env.VIDEOBOOK_TEST_UI_DIR = uiDir;
  }
  process.env.VIDEOBOOK_LIBRARY_DIR = join(rootDir, "books");
  process.env.VIDEOBOOK_APP_STATE_PATH = join(rootDir, "runtime", "app-state.json");

  if (project.config.watch) project.onTestsRerun(() => rm(uiDir, { recursive: true, force: true }));

  return async () => {
    await rm(runDir, { recursive: true, force: true, maxRetries: 3 });
  };
}
