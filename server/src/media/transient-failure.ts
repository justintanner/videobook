import { providerRefusal } from "../provider-refusal.js";

const TRANSIENT_FAILURE = /timed out|timed_out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed|failed \((?:429|500|502|503|504)\)/iu;
const UNCHARGED_ATTEMPT_PROVIDERS: ReadonlySet<string> = new Set(["flow2api"]);

export const MAX_GENERATION_RETRIES = 3;

export type FailedAttempt = {
  attempt: number;
  error: string;
  failedAt: string;
};

type RetriedSubmit<T> = {
  retries: number;
  delayMs: number;
  signal: AbortSignal;
  submit: () => Promise<T>;
  onFailedAttempt: (failed: FailedAttempt) => Promise<void>;
};

export type RetriedResult<T> = {
  value: T;
  attempts: number;
};

function failureMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error && error.cause.message !== error.message ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

export function isTransientProviderFailure(error: unknown): boolean {
  return providerRefusal(error) === null && TRANSIENT_FAILURE.test(failureMessage(error));
}

export function retriesRefusal(provider: string, retries: number): string | null {
  if (retries === 0 || UNCHARGED_ATTEMPT_PROVIDERS.has(provider)) return null;
  return `retries is for providers that do not charge for an attempt (${[...UNCHARGED_ATTEMPT_PROVIDERS].join(", ")}). With ${provider} a second attempt can be charged again, so send it yourself with retry_job.`;
}

function cancellation(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("The generation was cancelled");
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(cancellation(signal));
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancellation(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function afterAttempts(error: unknown, attempts: number): unknown {
  if (attempts === 1) return error;
  return new Error(`${failureMessage(error)} (after ${attempts} attempts)`, { cause: error });
}

export async function submitWithRetries<T>(request: RetriedSubmit<T>): Promise<RetriedResult<T>> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return { value: await request.submit(), attempts: attempt };
    } catch (error) {
      const last = attempt > request.retries || request.signal.aborted || !isTransientProviderFailure(error);
      if (last) throw afterAttempts(error, attempt);
      await request.onFailedAttempt({ attempt, error: failureMessage(error), failedAt: new Date().toISOString() });
      await pause(request.delayMs, request.signal);
    }
  }
}
