import { describe, expect, it } from "vitest";
import { hasLiveScanRecord, isFirstRun } from "@/lib/dashboard-state";
import type { DataSource } from "@/lib/fallback";
import type { DashboardData, Project } from "@/lib/types";

function project(id: string, lastScanAt: string | null): Project {
  return {
    id,
    name: id,
    path: `C:\\dev\\${id}`,
    status: "healthy",
    lastScanAt,
    healthScore: 100,
    validationWarnings: [],
  };
}

function data(
  overrides: { recent?: number; pending?: number; drift?: number } = {},
): DashboardData {
  const { recent = 0, pending = 0, drift = 0 } = overrides;
  return {
    health: {
      score: 100,
      delta: null,
      gateClean: pending === 0 && drift === 0,
      driftCount: drift,
      pendingCount: pending,
      currentRisk: "LOW",
      scoreDerived: true,
    },
    recentChanges: Array.from({ length: recent }, (_, i) => ({
      id: `c${i}`,
      filePath: `src/f${i}.ts`,
      summary: "changed",
      author: "alice",
      timeAgo: "1h ago",
      fileCount: 1,
      risk: "LOW" as const,
    })),
  };
}

describe("hasLiveScanRecord", () => {
  it("is true for a live source with a non-empty lastScanAt", () => {
    expect(hasLiveScanRecord([project("a", "2026-12-14T10:00:00Z")], "live")).toBe(true);
  });

  it("is true when only a non-selected project has the record", () => {
    expect(
      hasLiveScanRecord([project("sibling", null), project("root", "2026-12-14T10:00:00Z")], "live"),
    ).toBe(true);
  });

  const nonLive: DataSource[] = ["mock", "stale", "unavailable", "planned"];
  it.each(nonLive)("is false for source %s even when a scan time is present", (source) => {
    expect(hasLiveScanRecord([project("a", "2d ago")], source)).toBe(false);
  });

  it("is false when every project has a null lastScanAt", () => {
    expect(hasLiveScanRecord([project("a", null), project("b", null)], "live")).toBe(false);
  });

  it("is false for empty or whitespace-only lastScanAt", () => {
    expect(hasLiveScanRecord([project("a", ""), project("b", "   ")], "live")).toBe(false);
  });

  it("is false for an empty project list", () => {
    expect(hasLiveScanRecord([], "live")).toBe(false);
  });
});

describe("isFirstRun", () => {
  it("is true with no changes, a clean gate and no scan record", () => {
    expect(isFirstRun(data(), false)).toBe(true);
  });

  it("is false when a live scan record exists", () => {
    expect(isFirstRun(data(), true)).toBe(false);
  });

  it("is false when there are recent changes", () => {
    expect(isFirstRun(data({ recent: 1 }), false)).toBe(false);
  });

  it("is false when there are pending transactions", () => {
    expect(isFirstRun(data({ pending: 1 }), false)).toBe(false);
  });

  it("is false when there is drift", () => {
    expect(isFirstRun(data({ drift: 1 }), false)).toBe(false);
  });
});
