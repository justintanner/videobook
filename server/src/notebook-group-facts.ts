import type { NotebookDocument } from "videobook-engine";
import { notebookGridTag } from "videobook-engine/notebook-grid";
import { isRoundsGenerator, notebookRoundsModel } from "./notebook-rounds.js";

export type NotebookGroupActor = "you" | "chat" | "automation";

export interface NotebookGroupHeader {
  what?: string;
  why?: string;
  who?: NotebookGroupActor;
}

export type NotebookGroupHeaders = Record<string, NotebookGroupHeader>;

const ACTORS: readonly NotebookGroupActor[] = ["you", "chat", "automation"];

export interface NotebookGroupRun {
  ranBy: NotebookGroupActor | null;
  firstRunAt: string | null;
}

interface NotebookGroupInputFact {
  address: string;
  type: string;
  takeOf: string | null;
}

export interface NotebookGroupFact extends NotebookGroupRun {
  id: string;
  address: string;
  type: string;
  model: string | null;
  prompt: string;
  inputs: NotebookGroupInputFact[];
  takes: number;
}

type RunDocument = Pick<NotebookDocument, "cells" | "edges" | "notebookRunPlans" | "generationPlans">;

interface PlanRecord {
  target: string;
  surface: string | null;
  createdAt: string;
}

const WHAT_LIMIT = 40;
const WHY_LIMIT = 64;
const PROMPT_LIMIT = 400;

function recordValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function clipped(value: string, limit: number): string {
  const text = value.replace(/\s+/gu, " ").trim().replace(/\.+$/u, "");
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function planRecords(document: RunDocument): PlanRecord[] {
  const runPlans = (document.notebookRunPlans ?? []).flatMap((plan) => {
    const target = stringValue(recordValue(recordValue(plan.plan)?.notebookRun)?.targetCellId);
    return target ? [{ target, surface: stringValue(recordValue(plan.plan)?.sourceSurface), createdAt: plan.createdAt }] : [];
  });
  const generationPlans = (document.generationPlans ?? []).map((plan) => ({
    target: plan.cellId,
    surface: stringValue(recordValue(plan.plan)?.sourceSurface),
    createdAt: plan.createdAt,
  }));
  return [...runPlans, ...generationPlans];
}

function surfaceActor(surface: string | null): NotebookGroupActor {
  if (surface === "chat") return "chat";
  if (surface === "system") return "automation";
  return "you";
}

function firstPlansByTarget(document: RunDocument): Map<string, PlanRecord> {
  const first = new Map<string, PlanRecord>();
  for (const plan of planRecords(document).sort((left, right) => left.createdAt.localeCompare(right.createdAt))) {
    if (!first.has(plan.target)) first.set(plan.target, plan);
  }
  return first;
}

function takeActor(
  takeIds: readonly string[],
  takeActors: ReadonlyMap<string, NotebookGroupActor>,
): NotebookGroupActor | null {
  const known = takeIds
    .filter((id) => takeActors.has(id))
    .map((id) => ({ id, time: uuidv7Time(id) ?? Number.MAX_SAFE_INTEGER }))
    .sort((left, right) => left.time - right.time);
  return known[0] ? takeActors.get(known[0].id) ?? null : null;
}

export function uuidv7Time(id: string): number | null {
  const hex = id.replace(/-/gu, "").slice(0, 12);
  if (!/^[0-9a-f]{12}$/iu.test(hex) || id.charAt(14) !== "7") return null;
  return Number.parseInt(hex, 16);
}

function earliestTime(ids: readonly string[]): string | null {
  const times = ids.flatMap((id) => {
    const time = uuidv7Time(id);
    return time === null ? [] : [time];
  });
  return times.length > 0 ? new Date(Math.min(...times)).toISOString() : null;
}

export function notebookGroupRuns(
  document: RunDocument,
  takesByGenerator: ReadonlyMap<string, readonly string[]>,
  takeActors: ReadonlyMap<string, NotebookGroupActor> = new Map(),
): Map<string, NotebookGroupRun> {
  const plans = firstPlansByTarget(document);
  return new Map([...takesByGenerator].map(([generatorId, takeIds]) => {
    const plan = plans.get(generatorId);
    return [generatorId, {
      ranBy: plan ? surfaceActor(plan.surface) : takeActor(takeIds, takeActors),
      firstRunAt: earliestTime(takeIds) ?? plan?.createdAt ?? null,
    }];
  }));
}

export function notebookGroupFacts(
  document: RunDocument,
  takeActors: ReadonlyMap<string, NotebookGroupActor> = new Map(),
): NotebookGroupFact[] {
  const model = notebookRoundsModel(document);
  const takesByGenerator = new Map(model.generators.map((rounds) =>
    [rounds.generatorId, rounds.takes.map((take) => take.takeId)]));
  const runs = notebookGroupRuns(document, takesByGenerator, takeActors);
  const facts = model.generators.flatMap((rounds) => {
    const cell = model.cellsById.get(rounds.generatorId);
    if (!cell || !isRoundsGenerator(cell)) return [];
    const takeIds = new Set(rounds.takes.map((take) => take.takeId));
    const inputs = (model.parents.get(cell.id) ?? [])
      .filter((id) => !takeIds.has(id))
      .flatMap((id) => {
        const input = model.cellsById.get(id);
        if (!input) return [];
        const owner = model.takeOwner.get(id);
        const ownerCell = owner ? model.cellsById.get(owner) : undefined;
        return [{
          address: notebookGridTag(input.slot),
          type: input.type,
          takeOf: ownerCell ? notebookGridTag(ownerCell.slot) : null,
        }];
      });
    if (takeIds.size === 0 && inputs.length === 0) return [];
    const run = runs.get(cell.id) ?? { ranBy: null, firstRunAt: null };
    return [{
      id: cell.id,
      address: notebookGridTag(cell.slot),
      type: cell.type,
      model: cell.model ?? null,
      prompt: clipped(cell.prompt ?? "", PROMPT_LIMIT),
      inputs,
      takes: takeIds.size,
      ...run,
    }];
  });
  return facts.sort((left, right) =>
    (left.firstRunAt ?? "￿").localeCompare(right.firstRunAt ?? "￿"));
}

export function parseNotebookGroupHeaders(
  text: string,
  facts: readonly NotebookGroupFact[],
): NotebookGroupHeaders {
  const known = new Set(facts.map((fact) => fact.id));
  const parsed = recordValue(JSON.parse(text) as unknown);
  const entries = Array.isArray(parsed?.headers) ? parsed.headers : [];
  return Object.fromEntries(entries.flatMap((entry) => {
    const record = recordValue(entry);
    const id = stringValue(record?.id);
    const what = stringValue(record?.what);
    const why = stringValue(record?.why);
    if (!id || !known.has(id) || !what || !why) return [];
    return [[id, { what: clipped(what, WHAT_LIMIT), why: clipped(why, WHY_LIMIT) }]];
  }));
}

function storedActor(value: unknown): NotebookGroupActor | null {
  if (value === "astra") return "chat";
  return ACTORS.find((actor) => actor === value) ?? null;
}

function storedHeader(entry: unknown): NotebookGroupHeader | null {
  const record = recordValue(entry);
  const what = stringValue(record?.what);
  const why = stringValue(record?.why);
  const who = storedActor(record?.who);
  const header: NotebookGroupHeader = {
    ...(what && why ? { what, why } : {}),
    ...(who ? { who } : {}),
  };
  return Object.keys(header).length > 0 ? header : null;
}

export function storedNotebookGroupHeaders(value: unknown): NotebookGroupHeaders {
  const headers = recordValue(recordValue(value)?.headers);
  if (!headers) return {};
  return Object.fromEntries(Object.entries(headers).flatMap(([id, entry]) => {
    const header = storedHeader(entry);
    return header ? [[id, header]] : [];
  }));
}
