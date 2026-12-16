import type { DataSource } from "@/lib/fallback";
import type { DashboardData, Project } from "@/lib/types";

/**
 * True only when the projects list came from the live daemon and at least one
 * project carries a real scan timestamp. The mock fallback project has a fake
 * "2d ago" value, so a non-live source never counts. Sibling projects report no
 * scan time while the snapshot describes the daemon's own root project, so every
 * project is checked, not only the selected one.
 */
export function hasLiveScanRecord(
  projects: readonly Project[],
  projectsSource: DataSource,
): boolean {
  if (projectsSource !== "live") return false;
  return projects.some(
    (p) => typeof p.lastScanAt === "string" && p.lastScanAt.trim() !== "",
  );
}

/**
 * First run means nothing says the repository was scanned or has activity: no
 * recent changes, a clean gate (no pending, no drift) and no live scan record.
 * The score is UI-derived and deliberately not part of this test.
 */
export function isFirstRun(data: DashboardData, liveScanRecord: boolean): boolean {
  return (
    data.recentChanges.length === 0 &&
    data.health.pendingCount === 0 &&
    data.health.driftCount === 0 &&
    !liveScanRecord
  );
}
