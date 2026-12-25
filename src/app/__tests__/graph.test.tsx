import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GraphLegend } from "@/components/GraphLegend";
import GraphPage from "../graph/page";

const mocks = vi.hoisted(() => ({ fetchGraph: vi.fn() }));

vi.mock("@/lib/graph-data", () => ({ fetchGraph: mocks.fetchGraph }));
vi.mock("@/components/GraphCanvas", () => ({ GraphCanvas: () => null }));
vi.mock("@/components/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

afterEach(cleanup);

// The page sets "loading" on a timer, so answer later than that, as a request does.
const serve = (data: object) =>
  mocks.fetchGraph.mockImplementation(() => new Promise((done) => setTimeout(() => done({ data, source: "live" }), 5)));

describe("Graph page notice", () => {
  it("shows the Engine's notice as plain text, also for an empty graph", async () => {
    const notice = "Run `ledgerful index` <b>now</b>";
    serve({ nodes: [], edges: [], notice });
    render(<GraphPage />);
    expect(await screen.findByRole("note")).toHaveTextContent(notice);
    expect(screen.getByRole("note").querySelector("b")).toBeNull();
  });

  it("shows no note without one", async () => {
    serve({ nodes: [], edges: [] });
    render(<GraphPage />);
    await screen.findByText(/0 nodes/);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});

describe("Graph legend risk key", () => {
  it("names each drawn border colour and its level", () => {
    const levels = ["HIGH", "MEDIUM", "LOW", "TRIVIAL"] as const;
    render(<GraphLegend data={{ nodes: levels.map((riskLevel) => ({ id: riskLevel, type: "file", label: riskLevel, riskLevel })), edges: [] }} />);
    const legend = screen.getByRole("group", { name: "Graph legend" });
    for (const text of ["Red border: high risk", "Amber border: medium risk", "Green border: low risk", "Gray border: trivial or not rated"]) {
      expect(legend).toHaveTextContent(text);
    }
  });

  it("lists only the colours on screen", () => {
    render(<GraphLegend data={{ nodes: [{ id: "a", type: "file", label: "a" }], edges: [] }} />);
    const legend = screen.getByRole("group", { name: "Graph legend" });
    expect(legend).toHaveTextContent("Gray border: trivial or not rated");
    expect(legend).not.toHaveTextContent("Red border");
  });
});
