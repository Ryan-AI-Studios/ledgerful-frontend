import { describe, it, expect, vi, beforeEach } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, apiGet };
});

import { fetchStatus } from "../api/status";

const baseWire = {
  index_ready: true,
  graph_ready: true,
  pending_transactions: 0,
  unaudited_drift: 0,
  embedding_model_reachable: true,
  completion_model_reachable: true,
};

describe("status wire mapping", () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  it("maps is_demo to isDemo", async () => {
    apiGet.mockResolvedValue({ ...baseWire, is_demo: true });
    await expect(fetchStatus()).resolves.toMatchObject({ isDemo: true });
  });

  it("leaves isDemo undefined when the daemon omits the field", async () => {
    apiGet.mockResolvedValue({ ...baseWire });
    const status = await fetchStatus();
    expect(status.isDemo).toBeUndefined();
  });
});

describe("status model fields", () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  it("reads answers and embeddingState", async () => {
    apiGet.mockResolvedValue({
      ...baseWire,
      answers: { state: "cloud", name: "OpenRouter", key_missing: true },
      embedding_state: "not_set",
    });
    await expect(fetchStatus()).resolves.toMatchObject({
      answers: { state: "cloud", name: "OpenRouter", keyMissing: true },
      embeddingState: "not_set",
    });
  });

  it.each([
    [undefined, undefined],
    [null, null],
    ["off", 1],
    [{ state: "new-state", name: "x" }, "new-state"],
  ])("treats %j and %j as absent", async (answers, embeddingState) => {
    apiGet.mockResolvedValue({ ...baseWire, answers, embedding_state: embeddingState });
    const status = await fetchStatus();
    expect(status).not.toHaveProperty("answers");
    expect(status).not.toHaveProperty("embeddingState");
  });

  it("drops a name that is not text and a key flag that is not true", async () => {
    apiGet.mockResolvedValue({ ...baseWire, answers: { state: "cloud", name: ["x"], key_missing: "yes" } });
    expect((await fetchStatus()).answers).toEqual({ state: "cloud", keyMissing: false });
  });
});
