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
