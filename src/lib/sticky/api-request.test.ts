import { describe, expect, it, vi } from "vitest";
import { isRetryableRequestError, requestJson } from "./api-request";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const init = { method: "POST", headers: { "Idempotency-Key": "same-key" } };

describe("requestJson", () => {
  it("returns the data of a successful answer", async () => {
    const fetcher = vi.fn(async () => json({ data: { ok: true } }));
    await expect(requestJson("/x", init, { fetcher })).resolves.toEqual({ ok: true });
  });

  it("retries a dropped connection with the same key", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(json({ data: 1 }));
    await expect(requestJson("/x", init, { fetcher, delays: [0] })).resolves.toBe(1);
    const keys = fetcher.mock.calls.map(([, sent]) => new Headers(sent?.headers).get("Idempotency-Key"));
    expect(keys).toEqual(["same-key", "same-key"]);
  });

  it("gives up on a request that never answers and says it can be retried", async () => {
    const fetcher = vi.fn<typeof fetch>((_path, sent) => new Promise((_resolve, reject) => {
      sent?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    const failure = await requestJson("/x", init, { fetcher, timeoutMs: 5, delays: [0] }).catch((error: unknown) => error);
    expect(isRetryableRequestError(failure)).toBe(true);
    expect((failure as Error).message).toContain("taking too long");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("treats an HTML outage page as retryable instead of crashing", async () => {
    const fetcher = vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    const failure = await requestJson("/x", init, { fetcher, delays: [] }).catch((error: unknown) => error);
    expect(isRetryableRequestError(failure)).toBe(true);
    expect((failure as Error).message).not.toContain("JSON");
  });

  it("waits for an identical request that is still running", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: { message: "An identical request is still being processed." } }, 409))
      .mockResolvedValueOnce(json({ data: "done" }));
    await expect(requestJson("/x", init, { fetcher, delays: [0] })).resolves.toBe("done");
  });

  it("does not retry a change the server refused", async () => {
    const fetcher = vi.fn(async () => json({ error: { message: "Choose a later date." } }, 422));
    const failure = await requestJson("/x", init, { fetcher, delays: [0] }).catch((error: unknown) => error);
    expect(isRetryableRequestError(failure)).toBe(false);
    expect((failure as Error).message).toBe("Choose a later date.");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
