import type { Job, JobState } from "videobook-engine";
import { describe, expect, it } from "vitest";
import { diedWithEarlierServer } from "./request.js";

const SERVER_STARTED_AT = 1_000_000;

function job(state: JobState, startedAt: number | null): Job {
  return {
    id: 7,
    operationId: "op-7",
    type: "render_lyric_video",
    artifactId: "output",
    externalTaskId: null,
    state,
    payload: {},
    result: null,
    attempts: startedAt === null ? 0 : 1,
    maxAttempts: 1,
    error: null,
    enqueuedAt: 0,
    startedAt,
    finishedAt: null,
    leaseExpiresAt: null,
    fence: 1,
  };
}

describe("lyric video render requests", () => {
  it("treats a render still running from before this server started as stopped by the restart", () => {
    expect(diedWithEarlierServer(job("running", SERVER_STARTED_AT - 1), SERVER_STARTED_AT)).toBe(true);
    expect(diedWithEarlierServer(job("completing", SERVER_STARTED_AT - 60_000), SERVER_STARTED_AT)).toBe(true);
  });

  it("leaves renders of this server, queued ones and finished ones alone", () => {
    expect(diedWithEarlierServer(job("running", SERVER_STARTED_AT + 1), SERVER_STARTED_AT)).toBe(false);
    expect(diedWithEarlierServer(job("queued", null), SERVER_STARTED_AT)).toBe(false);
    for (const state of ["done", "failed", "aborted"] as const) expect(diedWithEarlierServer(job(state, SERVER_STARTED_AT - 1), SERVER_STARTED_AT)).toBe(false);
    expect(diedWithEarlierServer(null, SERVER_STARTED_AT)).toBe(false);
    expect(diedWithEarlierServer(job("running", Date.now()))).toBe(false);
  });
});
