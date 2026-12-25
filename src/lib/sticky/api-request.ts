/** Why a request failed, so callers can keep a change instead of dropping it. */
export class StickyRequestError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly status: number | null = null) {
    super(message);
    this.name = "StickyRequestError";
  }
}

export const REQUEST_TIMEOUT_MS = 15_000;
const RETRY_DELAYS_MS = [800, 2_500];
const RETRYABLE_STATUS = new Set([408, 425, 429, 502, 503, 504]);
const OFFLINE_MESSAGE = "Sticky could not reach the server. Your change is kept here until it saves.";
const TIMEOUT_MESSAGE = "Saving is taking too long. Your change is kept here until it saves.";

export function isRetryableRequestError(error: unknown) {
  return error instanceof StickyRequestError && error.retryable;
}

type RequestOptions = { fetcher?: typeof fetch; timeoutMs?: number; delays?: number[] };

async function attempt<T>(path: string, init: RequestInit, fetcher: typeof fetch, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const cancel = () => controller.abort();
  init.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const response = await fetcher(path, { ...init, signal: controller.signal });
    // Gateways answer outages with an HTML page, which is not a saved change.
    const payload = await response.json().catch((error: unknown) => {
      if (controller.signal.aborted) throw error;
      return null;
    }) as { data?: T; error?: { message?: string } } | null;
    if (!response.ok || payload === null) {
      const inProgress = response.status === 409 && /still being processed/i.test(payload?.error?.message ?? "");
      const retryable = payload === null || inProgress || RETRYABLE_STATUS.has(response.status);
      throw new StickyRequestError(
        payload?.error?.message && !inProgress ? payload.error.message : retryable ? OFFLINE_MESSAGE : "Sticky could not save that change.",
        retryable,
        response.status,
      );
    }
    return payload.data as T;
  } catch (error) {
    if (error instanceof StickyRequestError || init.signal?.aborted) throw error;
    throw new StickyRequestError(timedOut ? TIMEOUT_MESSAGE : OFFLINE_MESSAGE, true);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", cancel);
  }
}

/**
 * Sends one request with a time limit and a few quiet retries. Callers pass the
 * same headers for every attempt, so a write that did reach the server is
 * recognised by its Idempotency-Key and never applied twice.
 */
export async function requestJson<T>(path: string, init: RequestInit, options: RequestOptions = {}): Promise<T> {
  const delays = options.delays ?? RETRY_DELAYS_MS;
  for (let index = 0; ; index += 1) {
    try {
      return await attempt<T>(path, init, options.fetcher ?? fetch, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    } catch (error) {
      if (!isRetryableRequestError(error) || index >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[index]));
    }
  }
}
