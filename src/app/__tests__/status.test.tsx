import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StatusResponse } from "@/lib/types";
import StatusPage from "../status/page";

const mocks = vi.hoisted(() => ({ fetchStatus: vi.fn() }));

vi.mock("@/lib/status-data", () => ({ fetchStatus: mocks.fetchStatus }));
vi.mock("@/lib/DaemonStatusContext", () => ({ useDaemonStatusDetail: () => ({ latestEvent: null }) }));
vi.mock("@/components/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

afterEach(cleanup);

const base: StatusResponse = {
  indexReady: true, graphReady: true, pendingTransactions: 0, unauditedDrift: 0,
  embeddingModelReachable: false, completionModelReachable: false,
};

/** The row's text: name, detail, then the badge word. */
async function modelRows(extra: Partial<StatusResponse>) {
  mocks.fetchStatus.mockResolvedValue({ data: { ...base, ...extra }, source: "live" });
  render(<StatusPage />);
  await screen.findByText("Completion model");
  return screen.getAllByRole("listitem").slice(-2).map((item) => item.textContent);
}

describe("Status model rows", () => {
  it("behaves as before without the new fields", async () => {
    expect(await modelRows({ completionModelReachable: true })).toEqual([
      "Embedding modelunreachablewarning",
      "Completion modelreachableok",
    ]);
  });

  it.each<[Partial<StatusResponse>, string]>([
    [{ answers: { state: "off", keyMissing: false } }, "Offinfo"],
    [{ answers: { state: "not_set", keyMissing: false } }, "Not set upinfo"],
    [{ answers: { state: "cloud", name: "OpenRouter", keyMissing: false } }, "OpenRouter · cloud serviceinfo"],
    [{ answers: { state: "cloud", name: "OpenRouter", keyMissing: true } }, "OpenRouter · API key or settings missingwarning"],
    [{ answers: { state: "listed", name: "OpenRouter; Local", keyMissing: false } }, "Listed services: OpenRouter; Localinfo"],
    [{ answers: { state: "local", name: "Ollama", keyMissing: false } }, "Ollama · unreachablewarning"],
    [{ answers: { state: "local", name: "Ollama", keyMissing: false }, completionModelReachable: true }, "Ollama · reachableok"],
  ])("shows %j", async (extra, text) => {
    expect((await modelRows(extra))[1]).toBe("Completion model" + text);
  });

  it.each([
    ["not_set", "Not set upinfo"],
    ["reachable", "reachableok"],
    ["unreachable", "unreachablewarning"],
  ] as const)("shows embedding state %s", async (embeddingState, text) => {
    expect((await modelRows({ embeddingState }))[0]).toBe("Embedding model" + text);
  });
});
