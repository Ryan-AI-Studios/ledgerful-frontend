import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
    const nodes = levels.map((riskLevel) => ({ id: riskLevel, type: "file" as const, label: riskLevel, riskLevel }));
    render(<GraphLegend data={{ nodes: [...nodes, { id: "unrated", type: "file", label: "unrated" }], edges: [] }} />);
    const legend = screen.getByRole("group", { name: "Graph legend" });
    for (const text of ["Red border: high risk", "Amber border: medium risk", "Green border: low risk", "Gray border: trivial or not rated"]) {
      expect(legend).toHaveTextContent(text);
    }
  });

  it("names only the gray levels that are in the graph", () => {
    render(<GraphLegend data={{ nodes: [{ id: "a", type: "file", label: "a", riskLevel: "TRIVIAL" }], edges: [] }} />);
    const legend = screen.getByRole("group", { name: "Graph legend" });
    expect(legend).toHaveTextContent("Gray border: trivial");
    expect(legend).not.toHaveTextContent("not rated");
  });

  it("lists only the colours on screen", () => {
    render(<GraphLegend data={{ nodes: [{ id: "a", type: "file", label: "a" }], edges: [] }} />);
    const legend = screen.getByRole("group", { name: "Graph legend" });
    expect(legend).toHaveTextContent("Gray border: not rated");
    expect(legend).not.toHaveTextContent("trivial");
    expect(legend).not.toHaveTextContent("Red border");
  });
});

describe("Graph search before there is a graph", () => {
  const type = () =>
    fireEvent.change(screen.getByRole("searchbox", { name: "Search files and changes" }), { target: { value: "app" } });

  it("says nothing while the graph loads", () => {
    mocks.fetchGraph.mockImplementation(() => new Promise(() => {}));
    render(<GraphPage />);
    type();
    expect(screen.getByTestId("graph-search-status")).toBeEmptyDOMElement();
  });

  it("says nothing after a failed load", async () => {
    mocks.fetchGraph.mockImplementation(() => new Promise((_, fail) => setTimeout(() => fail(new Error("no")), 5)));
    render(<GraphPage />);
    await screen.findByText("Failed to load");
    type();
    expect(screen.getByTestId("graph-search-status")).toBeEmptyDOMElement();
  });

  it("still says that no node matches in a loaded graph", async () => {
    serve({ nodes: [], edges: [] });
    render(<GraphPage />);
    await screen.findByText(/0 nodes/);
    type();
    expect(screen.getByTestId("graph-search-status")).toHaveTextContent('No node matches "app"');
  });
});
