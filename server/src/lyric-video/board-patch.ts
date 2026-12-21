import { z } from "zod";
import type { BoardDocument, BoardShot } from "./model.js";
import { boardDocumentSchema } from "./model.js";

const deviceValue = z.record(z.string(), z.unknown());

export const boardEditSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set_shot"), shot: z.string().min(1), fields: z.record(z.string(), z.unknown()) }),
  z.strictObject({ op: z.literal("set_source"), shot: z.string().min(1), source: z.unknown() }),
  z.strictObject({ op: z.literal("add_device"), shot: z.string().min(1), device: deviceValue, index: z.number().int().min(0).optional() }),
  z.strictObject({ op: z.literal("replace_device"), shot: z.string().min(1), index: z.number().int().min(0), device: deviceValue }),
  z.strictObject({ op: z.literal("remove_device"), shot: z.string().min(1), index: z.number().int().min(0) }),
]);

export type BoardEdit = z.infer<typeof boardEditSchema>;

export type BoardPatchResult = { ok: true; document: BoardDocument } | { ok: false; message: string };

type ShotRecord = Record<string, unknown>;

const FIELDS_SET_ELSEWHERE = new Set(["id", "source"]);

class BoardPatchError extends Error {}

function shotIndex(shots: readonly BoardShot[], id: string, at: number): number {
  const index = shots.findIndex((shot) => shot.id === id);
  if (index < 0) throw new BoardPatchError(`edit ${at}: there is no shot ${id}`);
  return index;
}

function setFields(shot: ShotRecord, fields: Record<string, unknown>, at: number): ShotRecord {
  const blocked = Object.keys(fields).filter((key) => FIELDS_SET_ELSEWHERE.has(key));
  if (blocked.length > 0) throw new BoardPatchError(`edit ${at}: set_shot cannot change ${blocked.join(" or ")}; use set_source for a source`);
  const next: ShotRecord = { ...shot };
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

function devicesOf(shot: ShotRecord): ShotRecord[] {
  return Array.isArray(shot.devices) ? [...(shot.devices as ShotRecord[])] : [];
}

function checkedDeviceIndex(devices: readonly ShotRecord[], index: number, shot: string, at: number): number {
  if (index >= devices.length) throw new BoardPatchError(`edit ${at}: shot ${shot} has ${devices.length} device(s), so there is no device ${index}`);
  return index;
}

function applyEdit(shot: ShotRecord, edit: BoardEdit, at: number): ShotRecord {
  if (edit.op === "set_shot") return setFields(shot, edit.fields, at);
  if (edit.op === "set_source") return { ...shot, source: edit.source };
  const devices = devicesOf(shot);
  if (edit.op === "add_device") {
    devices.splice(Math.min(edit.index ?? devices.length, devices.length), 0, edit.device);
    return { ...shot, devices };
  }
  const index = checkedDeviceIndex(devices, edit.index, edit.shot, at);
  if (edit.op === "replace_device") devices[index] = edit.device;
  else devices.splice(index, 1);
  return { ...shot, devices };
}

function patched(document: BoardDocument, edits: readonly BoardEdit[]): unknown {
  const shots = document.shots.map((shot) => ({ ...shot }) as ShotRecord);
  edits.forEach((edit, at) => {
    const index = shotIndex(document.shots, edit.shot, at);
    shots[index] = applyEdit(shots[index]!, edit, at);
  });
  return { ...document, shots };
}

export function applyBoardEdits(document: BoardDocument, edits: readonly BoardEdit[]): BoardPatchResult {
  let next: unknown;
  try {
    next = patched(document, edits);
  } catch (error) {
    if (error instanceof BoardPatchError) return { ok: false, message: error.message };
    throw error;
  }
  const parsed = boardDocumentSchema.safeParse(next);
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error) };
  return { ok: true, document: parsed.data };
}
