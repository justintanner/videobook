import type { ArtifactKind, ArtifactManifestFile, Engine } from "videobook-engine";
import { findAudioFile, findVideoFile } from "videobook-engine";
import { extname } from "node:path";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);

export interface CleanFailedAssetsReport {
  cleared: string[];
  error_cleared: string[];
  errors: Array<{ assetId: string; message: string }>;
}

function hasMediaFile(files: ArtifactManifestFile[], kind: ArtifactKind): boolean {
  if (findVideoFile(files)) return true;
  if (findAudioFile(files, kind)) return true;
  return files.some((f) => {
    const ext = (f.extension ?? extname(f.name)).replace(/^\./, "").toLowerCase();
    return IMAGE_EXTENSIONS.has(ext);
  });
}

async function holdsMedia(engine: Engine, artifactId: string): Promise<boolean> {
  const artifact = engine.artifacts.get(artifactId);
  if (!artifact.ok) return false;
  const manifest = await engine.files.manifest(artifactId);
  return manifest.ok && hasMediaFile(manifest.value.files, artifact.value.kind);
}

export async function cleanFailedAssets(engine: Engine): Promise<CleanFailedAssetsReport> {
  const failuresRes = engine.jobs.failures.findAll();
  const failures = failuresRes.ok ? failuresRes.value : [];
  const report: CleanFailedAssetsReport = { cleared: [], error_cleared: [], errors: [] };

  for (const failure of failures) {
    const assetId = failure.artifactId;
    if (await holdsMedia(engine, assetId)) {
      const clearResult = await engine.jobs.failures.clear(assetId);
      if (clearResult.ok) report.error_cleared.push(assetId);
      else report.errors.push({ assetId, message: clearResult.error.message });
      continue;
    }
    const result = await engine.artifacts.delete(assetId);
    if (result.ok) report.cleared.push(assetId);
    else report.errors.push({ assetId, message: result.error.message });
  }

  return report;
}
