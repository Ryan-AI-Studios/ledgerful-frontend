import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeEntry, UiRiskLevel } from "@/lib/types";
import ChangesPage from "../changes/page";

const mocks = vi.hoisted(() => ({ fetchChanges: vi.fn() }));

vi.mock("@/lib/changes-data", () => ({ fetchChanges: mocks.fetchChanges }));
vi.mock("@/lib/DaemonStatusContext", () => ({
  useDaemonStatusDetail: () => ({ isDaemonOffline: false, sseState: "live" }),
}));
vi.mock("@/components/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

function row(summary: string, risk: UiRiskLevel): ChangeEntry {
  return {
    id: summary, filePath: `src/${summary}.ts`, summary, author: "a", timeAgo: "now", risk,
    fileCount: 1, filesChanged: 1, additions: 0, deletions: 0,
  };
}

const rows = [row("high", "HIGH"), row("medium", "MEDIUM"), row("low", "LOW"), row("trivial", "TRIVIAL"), row("unrated", "UNKNOWN")];

// The page sets "loading" on a timer, so answer later than that, as a request does.
const serve = (data: ChangeEntry[]) =>
  mocks.fetchChanges.mockImplementation(() => new Promise((done) => setTimeout(() => done({ data, source: "mock" }), 5)));

const scrollIntoView = vi.fn();
let reduceMotion = false;

beforeEach(() => {
  reduceMotion = false;
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduceMotion && query.includes("reduce") }));
  mocks.fetchChanges.mockReset();
  serve(rows);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

async function open() {
  render(<ChangesPage />);
  await screen.findByText("src/high.ts");
  return screen.getByRole("combobox", { name: "Filter by risk" });
}
const shown = () => rows.filter((entry) => screen.queryByText(entry.filePath)).map((entry) => entry.summary);
const evidenceButton = (name: string) =>
  screen.getByRole("row", { name: new RegExp(`src/${name}\\.ts`) }).querySelector("button")!;

describe("Changes risk filter", () => {
  it("filters the loaded rows and says how many of how many", async () => {
    const filter = await open();
    expect(filter).toBeEnabled();
    expect(screen.getAllByRole("option").slice(0, 3).map((option) => option.textContent))
      .toEqual(["All risks", "High and medium", "Low and trivial"]);
    expect(screen.getByText(/· 5 changes ·/)).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: "high-medium" } });
    expect(shown()).toEqual(["high", "medium"]);
    expect(screen.getByText(/· 2 of 5 changes ·/)).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: "low-trivial" } });
    expect(shown()).toEqual(["low", "trivial"]);
    fireEvent.change(filter, { target: { value: "all" } });
    expect(shown()).toHaveLength(5);
    expect(mocks.fetchChanges).toHaveBeenCalledTimes(1);
  });

  it("says when nothing matches", async () => {
    serve([rows[0]]);
    const filter = await open();
    fireEvent.change(filter, { target: { value: "low-trivial" } });
    expect(screen.getByText("No changes match this risk filter.")).toBeInTheDocument();
    expect(screen.getByText(/· 0 of 1 changes ·/)).toBeInTheDocument();
  });

  it("closes the panel of a filtered-away row and leaves focus on the filter", async () => {
    const filter = await open();
    fireEvent.click(evidenceButton("high"));
    filter.focus();
    fireEvent.change(filter, { target: { value: "high-medium" } });
    expect(screen.getByRole("region", { name: "Change evidence" })).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: "low-trivial" } });
    expect(screen.queryByRole("region", { name: "Change evidence" })).not.toBeInTheDocument();
    // The reset for vanished rows runs on a timer and would move focus to the time range.
    await new Promise((done) => setTimeout(done, 10));
    expect(filter).toHaveFocus();
    fireEvent.change(filter, { target: { value: "all" } });
    expect(screen.queryByRole("region", { name: "Change evidence" })).not.toBeInTheDocument();
  });
});

describe("opening change evidence", () => {
  it.each([[false, "smooth"], [true, "auto"]])(
    "moves focus to the heading and scrolls to it (reduced motion %s)",
    async (reduced, behavior) => {
      reduceMotion = reduced;
      await open();
      const trigger = evidenceButton("low");
      fireEvent.click(trigger);
      expect(screen.getByRole("heading", { name: "Change evidence" })).toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ behavior, block: "start" });
      expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole("region", { name: "Change evidence" }));
      fireEvent.click(screen.getByRole("button", { name: "Close evidence" }));
      expect(trigger).toHaveFocus();
    },
  );

  it("does not take focus again when a reload brings the open panel back", async () => {
    await open();
    fireEvent.click(evidenceButton("low"));
    const range = screen.getByRole("combobox", { name: "Time range" });
    range.focus();
    fireEvent.change(range, { target: { value: "30" } });
    await waitFor(() => expect(mocks.fetchChanges).toHaveBeenCalledTimes(2));
    await screen.findByRole("region", { name: "Change evidence" });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Change evidence" })).not.toHaveFocus();
  });
});

describe("Changes with an empty window", () => {
  const wider = () => screen.queryByRole("button", { name: /^Show last/ });

  it("names the window at each step and offers the next one until the last", async () => {
    serve([]);
    render(<ChangesPage />);
    for (const [days, next] of [[7, 30], [30, 90], [90, 365]]) {
      await screen.findByText(`No changes in the last ${days} days.`);
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent(`Last ${days} days · 0 changes`);
      const button = screen.getByRole("button", { name: `Show last ${next} days` });
      button.focus();
      fireEvent.click(button);
      const range = screen.getByRole("combobox", { name: "Time range" });
      expect(document.activeElement).toBe(range);
      expect(range).toHaveValue(String(next));
      // Until the wider answer arrives, the text names the window that was loaded.
      expect(screen.getByText(`No changes in the last ${days} days.`)).toBeInTheDocument();
      expect(status).toHaveTextContent(`Last ${days} days · 0 changes`);
      expect(mocks.fetchChanges).toHaveBeenLastCalledWith(next);
      // The page is loading and does not claim the wider window yet.
      expect(screen.getAllByRole("button", { name: "Loading…" })).toHaveLength(2);
      expect(screen.queryByText(/widest window/)).not.toBeInTheDocument();
    }
    await screen.findByText("No changes in the last 365 days.");
    expect(screen.getByText("Showing the widest window supported (365 days).")).toBeInTheDocument();
    expect(wider()).not.toBeInTheDocument();
    expect(screen.queryByText("No entries found.")).not.toBeInTheDocument();
  });

  it("ignores the answer of an older request", async () => {
    serve([]);
    render(<ChangesPage />);
    await screen.findByText("No changes in the last 7 days.");
    const answers: ((answer: { data: ChangeEntry[]; source: string }) => void)[] = [];
    mocks.fetchChanges.mockImplementation(() => new Promise((done) => { answers.push(done); }));
    fireEvent.click(screen.getByRole("button", { name: "Show last 30 days" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), { target: { value: "90" } });
    expect(await screen.findByText("Loading the last 90 days…")).toBeInTheDocument();
    await act(async () => answers[1]({ data: rows, source: "mock" }));
    await act(async () => answers[0]({ data: [], source: "mock" }));
    expect(screen.getByRole("status")).toHaveTextContent("Last 90 days · 5 changes");
    expect(screen.getByText("src/high.ts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Load more/ })).toBeEnabled();
  });

  it("keeps focus on the range when the wider window has rows", async () => {
    serve([]);
    render(<ChangesPage />);
    await screen.findByText("No changes in the last 7 days.");
    serve(rows);
    fireEvent.click(screen.getByRole("button", { name: "Show last 30 days" }));
    await screen.findByText("src/high.ts");
    expect(wider()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Time range" }));
  });
});
