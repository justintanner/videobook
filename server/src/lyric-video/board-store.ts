import type { Engine } from "videobook-engine";
import { z } from "zod";
import type { BoardDocument } from "./model.js";
import { boardDocumentSchema } from "./model.js";

export const BOARD_FILE = "lyric-video-board.json";

export interface StoredBoard {
  revision: number;
  updatedAt: string | null;
  document: BoardDocument | null;
}

export type BoardWriteResult =
  | { ok: true; revision: number; updatedAt: string; commit: string | null }
  | { ok: false; code: "conflict"; revision: number; message: string }
  | { ok: false; code: "invalid" | "not_found"; message: string };

const storedSchema = z.strictObject({
  revision: z.number().int().positive(),
  updatedAt: z.string().min(1),
  document: boardDocumentSchema,
});

const writeChains = new Map<string, Promise<void>>();

const EMPTY_BOARD: StoredBoard = { revision: 0, updatedAt: null, document: null };

function parseStored(songArtifactId: string, bytes: Buffer): StoredBoard {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(`${BOARD_FILE} on ${songArtifactId} is not JSON`);
  }
  const parsed = storedSchema.safeParse(json);
  if (!parsed.success) throw new Error(`${BOARD_FILE} on ${songArtifactId} is not a lyric video board: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export async function readBoard(engine: Engine, songArtifactId: string): Promise<StoredBoard> {
  const artifact = engine.artifacts.get(songArtifactId);
  if (!artifact.ok) throw new Error(`Song ${songArtifactId} not found: ${artifact.error.message}`);
  const read = await engine.files.read(artifact.value.artifactId, BOARD_FILE);
  if (!read.ok) {
    if (read.error.code === "NOT_FOUND") return EMPTY_BOARD;
    throw new Error(`Could not read ${BOARD_FILE} on ${songArtifactId}: ${read.error.message}`);
  }
  return parseStored(songArtifactId, read.value);
}

async function writeUnlocked(engine: Engine, songArtifactId: string, document: BoardDocument, expectedRevision: number): Promise<BoardWriteResult> {
  const parsed = boardDocumentSchema.safeParse(document);
  if (!parsed.success) return { ok: false, code: "invalid", message: z.prettifyError(parsed.error) };
  if (parsed.data.songArtifactId !== songArtifactId) {
    return { ok: false, code: "invalid", message: `The board names song ${parsed.data.songArtifactId}, not ${songArtifactId}` };
  }
  if (!engine.artifacts.get(songArtifactId).ok) return { ok: false, code: "not_found", message: `Song ${songArtifactId} not found` };
  const current = await readBoard(engine, songArtifactId);
  if (current.revision !== expectedRevision) {
    return {
      ok: false,
      code: "conflict",
      revision: current.revision,
      message: `The board is at revision ${current.revision}, not ${expectedRevision}: read it again, then apply the change`,
    };
  }
  const stored = { revision: current.revision + 1, updatedAt: new Date().toISOString(), document: parsed.data };
  const written = await engine.files.write(songArtifactId, BOARD_FILE, `${JSON.stringify(stored, null, 2)}\n`);
  if (!written.ok) throw new Error(`Could not write ${BOARD_FILE} on ${songArtifactId}: ${written.error.message}`);
  return { ok: true, revision: stored.revision, updatedAt: stored.updatedAt, commit: written.revision ?? null };
}

export async function writeBoard(engine: Engine, songArtifactId: string, document: BoardDocument, expectedRevision: number): Promise<BoardWriteResult> {
  const previous = writeChains.get(songArtifactId) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(() => writeUnlocked(engine, songArtifactId, document, expectedRevision));
  const tail = result.then(() => undefined, () => undefined);
  writeChains.set(songArtifactId, tail);
  return await result.finally(() => {
    if (writeChains.get(songArtifactId) === tail) writeChains.delete(songArtifactId);
  });
}
