import { describe, it, expect, vi } from "vitest";
import { routeChatCall } from "../../src/services/router.js";
import { loadConfig } from "../../src/config.js";
import { CooldownCache } from "../../src/cache/cooldownCache.js";

const config = { ...loadConfig(), requestTimeoutMs: 60000 };
const models = [
  { id: "m1", name: "M1", created: 300, context_length: 3000 },
  { id: "m2", name: "M2", created: 200, context_length: 2000 },
  { id: "m3", name: "M3", created: 100, context_length: 1000 },
];

function resp(status: number, body: string) {
  return new Response(body, { status });
}
function jsonResp(status: number, obj: unknown) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

describe("routeChatCall", () => {
  it("succeeds on first model", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(jsonResp(200, { ok: true }));
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    expect(out.kind).toBe("ok");
    expect((out as any).model).toBe("m1");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("falls back on 429/500 to next model", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(500, "err"))
      .mockResolvedValueOnce(jsonResp(200, { ok: true }));
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    expect(out.kind).toBe("ok");
    expect((out as any).model).toBe("m3");
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("does NOT fallback on 400 context-length", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      jsonResp(400, { error: { message: "maximum context length exceeded" } }),
    );
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    expect(out.kind).toBe("context-length");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("does NOT fallback on other 400", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      jsonResp(400, { error: { message: "bad role" } }),
    );
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    expect(out.kind).toBe("client-error");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns all-failed when every model fails", async () => {
    const fetchFn = vi.fn().mockResolvedValue(resp(429, "rate"));
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    expect(out.kind).toBe("all-failed");
    expect((out as any).attempts).toBe(3);
  });

  it("tries all free candidates without a fixed attempt limit", async () => {
    const fetchFn = vi.fn().mockResolvedValue(resp(503, "down"));
    const out = await routeChatCall({
      body: { messages: [] },
      models,
      config,
      fetchFn,
    });
    expect(out.kind).toBe("all-failed");
    expect((out as any).attempts).toBe(3);
  });

  it("strips client models from upstream payload", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResp(200, {}));
    await routeChatCall({ body: { messages: [], models: ["paid/model"] }, models, config, fetchFn });
    const sent = JSON.parse((fetchFn.mock.calls[0]![1] as any).body);
    expect(sent.models).toBeUndefined();
    expect(sent.model).toBe("m1");
  });

  it("tries free candidates before user fallback models", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(jsonResp(200, {}));
    const out = await routeChatCall({
      body: { messages: [], models: ["paid/fallback"] },
      models,
      config,
      fetchFn,
    });
    expect((out as any).model).toBe("paid/fallback");
    expect(fetchFn).toHaveBeenCalledTimes(4);
    const calledModels = fetchFn.mock.calls.map((c) => JSON.parse((c[1] as any).body).model);
    expect(calledModels).toEqual(["m1", "m2", "m3", "paid/fallback"]);
  });

  it("stops at user fallback for context-length", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(jsonResp(400, { error: { message: "maximum context length exceeded" } }));
    const out = await routeChatCall({
      body: { messages: [], models: ["paid/fallback"] },
      models,
      config,
      fetchFn,
    });
    expect(out.kind).toBe("context-length");
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it("forwards Authorization only when provided", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResp(200, {}));
    await routeChatCall({ body: { messages: [] }, apiKey: "secret", models, config, fetchFn });
    const headers = (fetchFn.mock.calls[0]![1] as any).headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer secret");
  });

  it("sets default HTTP-Referer / X-Title / User-Agent headers", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResp(200, {}));
    await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    const headers = (fetchFn.mock.calls[0]![1] as any).headers as Headers;
    expect(headers.get("HTTP-Referer")).toBe("https://flachesis.org");
    expect(headers.get("X-Title")).toBe("OpenCode");
    expect(headers.get("User-Agent")).toBe("openrouter-free-router/0.1");
  });

  it("prefers client HTTP-Referer / X-Title / User-Agent and forwards other headers", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResp(200, {}));
    const headers = new Headers({
      "HTTP-Referer": "https://client.example",
      "X-Title": "Client App",
      "User-Agent": "client/1.0",
      "X-Request-Id": "req-1",
      Host: "router.local",
      Cookie: "session=secret",
      "Content-Length": "12",
      "Accept-Encoding": "gzip",
      "Proxy-Authorization": "Basic eA==",
      Connection: "keep-alive, x-hop",
      "X-Hop": "drop-me",
    });
    await routeChatCall({ body: { messages: [] }, headers, models, config, fetchFn });
    const sent = (fetchFn.mock.calls[0]![1] as any).headers as Headers;
    expect(sent.get("HTTP-Referer")).toBe("https://client.example");
    expect(sent.get("X-Title")).toBe("Client App");
    expect(sent.get("User-Agent")).toBe("client/1.0");
    expect(sent.get("X-Request-Id")).toBe("req-1");
    expect(sent.get("Host")).toBeNull();
    expect(sent.get("Cookie")).toBeNull();
    expect(sent.get("Content-Length")).toBeNull();
    expect(sent.get("Accept-Encoding")).toBeNull();
    expect(sent.get("Proxy-Authorization")).toBeNull();
    expect(sent.get("Connection")).toBeNull();
    expect(sent.get("X-Hop")).toBeNull();
    expect(sent.get("Authorization")).toBeNull();
    expect(sent.get("Content-Type")).toBe("application/json");
  });

  it("falls back when client identity headers are blank", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResp(200, {}));
    const headers = new Headers({
      "HTTP-Referer": "  ",
      "X-Title": "",
      "User-Agent": " \t ",
    });
    await routeChatCall({ body: { messages: [] }, headers, models, config, fetchFn });
    const sent = (fetchFn.mock.calls[0]![1] as any).headers as Headers;
    expect(sent.get("HTTP-Referer")).toBe("https://flachesis.org");
    expect(sent.get("X-Title")).toBe("OpenCode");
    expect(sent.get("User-Agent")).toBe("openrouter-free-router/0.1");
  });
});

describe("routeChatCall + cooldown", () => {
  function sentModels(fetchFn: any): string[] {
    return fetchFn.mock.calls.map((c: any[]) => JSON.parse(c[1].body).model);
  }
  // Fresh Response per call: a Response body can only be read once.
  const okAlways = () => vi.fn().mockImplementation(() => Promise.resolve(jsonResp(200, {})));

  it("marks a model cooling down on retryable failure and skips it next request", async () => {
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate")) // m1 fails on request 1
      .mockImplementation(() => Promise.resolve(jsonResp(200, {})));
    const out1 = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect((out1 as any).model).toBe("m2");
    expect(cooldown.isCooling("m1")).toBe(true);

    const out2 = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect((out2 as any).model).toBe("m2");
    expect(sentModels(fetchFn)).toEqual(["m1", "m2", "m2"]); // request 2 skipped m1
  });

  it("logs the failure reason when marking cooldown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate limited"))
      .mockImplementation(() => Promise.resolve(jsonResp(200, {})));
    await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("[cooldown] m1: upstream 429");
    warn.mockRestore();
  });

  it("marks cooldown also when the non-streaming body read fails", async () => {
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn().mockImplementation(() =>
      Promise.resolve(jsonResp(200, { error: { message: "boom", code: 503 } })),
    );
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect(out.kind).toBe("all-failed");
    expect(cooldown.isCooling("m1")).toBe(true);
    expect(cooldown.isCooling("m2")).toBe(true);
    expect(cooldown.isCooling("m3")).toBe(true);
  });

  it("does NOT mark cooldown on context-length", async () => {
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn().mockResolvedValueOnce(
      jsonResp(400, { error: { message: "maximum context length exceeded" } }),
    );
    await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect(cooldown.isCooling("m1")).toBe(false);
    expect(cooldown.size).toBe(0);
  });

  it("does NOT mark cooldown on other client errors", async () => {
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn().mockResolvedValueOnce(
      jsonResp(400, { error: { message: "bad role" } }),
    );
    await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect(cooldown.isCooling("m1")).toBe(false);
    expect(cooldown.size).toBe(0);
  });

  it("marks cooldown for streaming failures too", async () => {
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn().mockImplementation(() => Promise.resolve(resp(503, "down")));
    const out = await routeChatCall({ body: { messages: [], stream: true }, models, config, fetchFn, cooldown });
    expect(out.kind).toBe("all-failed");
    expect(cooldown.isCooling("m1")).toBe(true);
    expect(cooldown.isCooling("m2")).toBe(true);
  });

  it("clears cooldown when a forced attempt succeeds", async () => {
    let now = 1_000_000;
    const cooldown = new CooldownCache(600_000, () => now);
    cooldown.markFailed("m3"); // marked first → least remaining
    now += 1000;
    cooldown.markFailed("m2");
    now += 1000;
    cooldown.markFailed("m1"); // all free models cooling → forced attempt picks m3
    const fetchFn = okAlways();
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect((out as any).model).toBe("m3");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(cooldown.isCooling("m3")).toBe(false);
    expect(cooldown.isCooling("m1")).toBe(true);
    expect(cooldown.isCooling("m2")).toBe(true);

    // m1/m2 still cooling so the next request goes straight to m3.
    const out2 = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect((out2 as any).model).toBe("m3");
    expect(sentModels(fetchFn)).toEqual(["m3", "m3"]);
  });

  it("never cools down user fallback models", async () => {
    const cooldown = new CooldownCache(600_000);
    const fetchFn = vi.fn().mockImplementation(() => Promise.resolve(resp(429, "rate")));
    const out = await routeChatCall({
      body: { messages: [], models: ["paid/fallback"] },
      models,
      config,
      fetchFn,
      cooldown,
    });
    expect(out.kind).toBe("all-failed");
    expect(cooldown.isCooling("m1")).toBe(true);
    expect(cooldown.isCooling("paid/fallback")).toBe(false);
    expect(cooldown.size).toBe(3);

    // Even an explicitly cooled fallback id is still tried as a user fallback.
    // (Fresh tracker so only the fallback itself is cooling.)
    const cooldown2 = new CooldownCache(600_000);
    cooldown2.markFailed("paid/fallback");
    const fetchFn2 = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockImplementation(() => Promise.resolve(jsonResp(200, {})));
    const out2 = await routeChatCall({
      body: { messages: [], models: ["paid/fallback"] },
      models,
      config,
      fetchFn: fetchFn2,
      cooldown: cooldown2,
    });
    expect((out2 as any).model).toBe("paid/fallback");
    expect(sentModels(fetchFn2)).toEqual(["m1", "m2", "m3", "paid/fallback"]);
  });

  it("cooldown of 0 disables filtering entirely", async () => {
    const cooldown = new CooldownCache(0);
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockImplementation(() => Promise.resolve(jsonResp(200, {})));
    const out1 = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect((out1 as any).model).toBe("m2");
    const out2 = await routeChatCall({ body: { messages: [] }, models, config, fetchFn, cooldown });
    expect((out2 as any).model).toBe("m1"); // no cooldown → normal order
    expect(sentModels(fetchFn)).toEqual(["m1", "m2", "m1"]);
  });

  it("behaves as before when no cooldown is provided", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(resp(429, "rate"))
      .mockResolvedValueOnce(jsonResp(200, {}));
    const out = await routeChatCall({ body: { messages: [] }, models, config, fetchFn });
    expect(out.kind).toBe("ok");
    expect((out as any).model).toBe("m3");
  });
});
