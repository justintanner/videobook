import { describe, expect, it } from "vitest";
import { CLAIM_RETRY_INTERVAL_MS } from "./jobs/_lease.js";
import {
  currentAwaitNotebookOutputPollMs,
  currentQueuePollIntervalMs,
  DEFAULT_AWAIT_NOTEBOOK_OUTPUT_POLL_MS,
  DEFAULT_QUEUE_POLL_INTERVAL_MS,
} from "./poll-intervals.js";
import { STATUS_POLL_MIN_INTERVAL_MS } from "./x/post-to-x.js";

describe("deterministic test clocks", () => {
  it("keeps production lease and X poll intervals unchanged", () => {
    expect(CLAIM_RETRY_INTERVAL_MS).toBe(1_000);
    expect(STATUS_POLL_MIN_INTERVAL_MS).toBe(2_000);
    expect(DEFAULT_QUEUE_POLL_INTERVAL_MS).toBe(250);
    expect(DEFAULT_AWAIT_NOTEBOOK_OUTPUT_POLL_MS).toBe(2_000);
  });

  it("polls the queue and notebook output faster inside vitest only", () => {
    expect(currentQueuePollIntervalMs()).toBe(50);
    expect(currentAwaitNotebookOutputPollMs()).toBe(50);
    const previous = process.env.VITEST;
    delete process.env.VITEST;
    try {
      expect(currentQueuePollIntervalMs()).toBe(DEFAULT_QUEUE_POLL_INTERVAL_MS);
      expect(currentAwaitNotebookOutputPollMs()).toBe(DEFAULT_AWAIT_NOTEBOOK_OUTPUT_POLL_MS);
    } finally {
      if (previous === undefined) delete process.env.VITEST;
      else process.env.VITEST = previous;
    }
  });
});
