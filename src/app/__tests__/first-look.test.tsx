import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComplianceSummaryCards } from "@/components/ComplianceSummaryCards";
import { SignatureValidationTable } from "@/components/SignatureValidationTable";
import { VerificationTrendSparkline } from "@/components/VerificationTrendSparkline";
import type { ComplianceSummary, LedgerEntry, TrendPoint } from "@/lib/types";
import LedgerPage from "../ledger/page";
import TrendsPage from "../trends/page";

const mocks = vi.hoisted(() => ({ fetchTrends: vi.fn(), fetchLedger: vi.fn() }));

vi.mock("@/lib/trends-data", () => ({ fetchTrends: mocks.fetchTrends }));
vi.mock("@/lib/ledger-data", () => ({ fetchLedger: mocks.fetchLedger }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

afterEach(cleanup);

describe("Signature table", () => {
  it("calls the recorded entity an entity, never a signer", () => {
    render(<SignatureValidationTable entries={[{
      txId: "tx-1", entity: "src/pricing.js", summary: "s", committedAt: "2026-01-01T00:00:00Z",
      status: "VALID", category: "FEATURE",
    }]} />);
    expect(screen.getByRole("columnheader", { name: "Entity" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Filter by entity" })).toHaveTextContent("All Entities");
    expect(screen.getByRole("textbox", { name: "Search transactions, entities, summaries, or categories" }))
      .toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/signer/i);
  });

  it("says there are no records when there are none", () => {
    render(<SignatureValidationTable entries={[]} />);
    expect(screen.getByText("No signature records.")).toBeInTheDocument();
  });
});

describe("Compliance cards", () => {
  const summary: ComplianceSummary = { totalSigned: 4, validityPercent: 100, hotspotDeltaPercent: 0 };
  const show = (change: Partial<ComplianceSummary>) =>
    render(<ComplianceSummaryCards summary={{ ...summary, ...change }} source="live" />);

  it("says all signatures are valid, not that an audit was clean", () => {
    show({});
    expect(screen.getByText("All signatures valid")).toBeInTheDocument();
    expect(screen.queryByText("Clean audit")).not.toBeInTheDocument();
  });

  it("says neither valid nor invalid with no signatures", () => {
    show({ totalSigned: 0, validityPercent: 0 });
    expect(screen.getByText("No signatures")).toBeInTheDocument();
    expect(screen.getByText("N/A")).not.toHaveClass("text-[var(--color-danger)]");
    expect(screen.queryByText("0%")).not.toBeInTheDocument();
    expect(screen.queryByText("Action required")).not.toBeInTheDocument();
    expect(screen.queryByText("All signatures valid")).not.toBeInTheDocument();
  });

  it.each([
    [0, "No change in hotspots"],
    [-5, "5% reduction in hotspots"],
    [5, "5% increase in hotspots"],
    [null, "Hotspot change not recorded"],
    [undefined, "Hotspot change not recorded"],
  ])("words a hotspot change of %s", (hotspotDeltaPercent, text) => {
    show({ hotspotDeltaPercent });
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe("Verification trend", () => {
  const region = () => screen.getByRole("region", { name: /Verification trend sparkline/ });
  const lines = () => [...region().querySelectorAll("polyline")];

  it("draws one point as a visible dot with its values in the name", () => {
    render(<VerificationTrendSparkline data={[{ date: "2026-12-31", passed: 3, failed: 1 }]} />);
    expect(region()).toHaveAccessibleName(
      "Verification trend sparkline showing 3 passed and 1 failed on 2026-12-31",
    );
    expect(lines()).toHaveLength(2);
    for (const line of lines()) {
      const [from, to] = line.getAttribute("points")!.split(" ");
      expect(from).toMatch(/^199\.5,/);
      expect(to).toBe(from.replace("199.5", "200.5"));
      expect(line).toHaveAttribute("stroke-linecap", "round");
      expect(line).toHaveAttribute("stroke-width", "8");
    }
    expect(screen.getByText("2026-12-31")).toBeInTheDocument();
  });

  it("says when there is no data", () => {
    render(<VerificationTrendSparkline data={[]} />);
    expect(screen.getByText("No trend data available")).toBeInTheDocument();
  });
});

describe("Hotspot trend", () => {
  const serve = (data: TrendPoint[]) => mocks.fetchTrends.mockResolvedValue({ data, source: "live" });

  it("draws one point and keeps its text alternative", async () => {
    serve([{ date: "2026-12-31", score: 55, changes: 4, highRiskCount: 0 }]);
    render(<TrendsPage />);
    const chart = await screen.findByRole("img", {
      name: "90-Day Hotspot History Chart: one point, score 55 on 2026-12-31",
    });
    expect(chart.querySelector("circle")).toHaveAttribute("cx", "500");
  });

  it("says when there is no data", async () => {
    serve([]);
    render(<TrendsPage />);
    expect(await screen.findByText("No trend data available for this range.")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Hotspot History Chart/ })).not.toBeInTheDocument();
  });
});

describe("Ledger page", () => {
  it("shows an unknown author and a missing risk as not recorded", async () => {
    const entry: LedgerEntry = {
      txId: "tx-1", category: "FEATURE", status: "COMMITTED", summary: "s", reason: "r",
      author: "unknown", timeAgo: "now", files: [], hotspotsCrossed: null, testsRun: null,
      flakes: null, risk: "UNKNOWN", verificationStatus: null,
    };
    // The page sets "loading" on a timer, so answer later than that, as a request does.
    mocks.fetchLedger.mockImplementation(() => new Promise((done) => setTimeout(() => done({ data: [entry], source: "live" }), 5)));
    render(<LedgerPage />);
    await screen.findByText("tx-1");
    const row = screen.getByRole("row", { name: /tx-1/ });
    expect(row).toHaveTextContent(/Not recorded.*Not recorded/);
    expect(row).not.toHaveTextContent(/unknown|UNK/);
    fireEvent.change(screen.getByRole("combobox", { name: "Filter by author" }), { target: { value: "unknown" } });
    expect(screen.getByRole("option", { name: "Not recorded" })).toHaveValue("unknown");
    expect(screen.getByText("tx-1")).toBeInTheDocument();
  });
});
