import type { EvidenceCapability, EvidenceKey } from "./api/change-evidence-decoder";

export type RiskLevel = "HIGH" | "MEDIUM" | "LOW" | "TRIVIAL";

/** Risk after shared normalizeRiskLevel — missing/unknown never becomes LOW. */
export type UiRiskLevel = RiskLevel | "UNKNOWN";

export interface ProjectHealth {
  /**
   * False when the daemon event carried unknown counts, so `score`, `driftCount`
   * and `pendingCount` are not a clean posture.
   */
  countsKnown?: boolean;
  score: number;
  /** Null when no historical baseline is available (never invent 0). */
  delta: number | null;
  /** Gate clean when pending===0 && drift===0 — not crypto "Verified". */
  gateClean: boolean;
  driftCount: number;
  pendingCount: number;
  currentRisk: UiRiskLevel;
  /** Always true: score is computeUiHealthScore, not an engine metric. */
  scoreDerived: true;
}

export interface RecentChange {
  id: string;
  filePath: string;
  summary: string;
  author: string;
  timeAgo: string;
  fileCount: number;
  risk: UiRiskLevel;
  prNumber?: number;
  prStatus?: "Open" | "Merged" | "Closed";
}

export interface ChangeEntry extends RecentChange {
  filesChanged: number;
  additions: number;
  deletions: number;
  evidenceKey?: EvidenceKey;
  evidenceIdentityInvalid?: boolean;
}

export interface DashboardData {
  health: ProjectHealth;
  recentChanges: RecentChange[];
}

/** Exhaustive status: unknown wire entry_type maps to OTHER (never forced COMMITTED). */
export type LedgerStatus = "COMMITTED" | "PENDING" | "ROLLED_BACK" | "OTHER";

export interface BoundVerificationCommand {
  command: string;
  exitCode: number;
  durationMs: number;
}

export interface BoundVerificationRun {
  runId: number;
  runTimestamp: string;
  overallPass: boolean;
  stale: boolean;
  /** False when the plan is null or the step count matches. Null when unknown. */
  partial: boolean | null;
  commands: BoundVerificationCommand[];
}

export interface BoundSnapshot {
  runTimestamp: string;
  head: string | null;
  headStatus: string;
}

export interface LedgerEntry {
  txId: string;
  category: string;
  status: LedgerStatus;
  /** Raw entry_type from the wire when status is OTHER. */
  entryTypeRaw?: string;
  summary: string;
  reason: string;
  reasonKind?: string;
  riskSource?: string;
  author: string;
  timeAgo: string;
  files: { path: string; additions: number | null; deletions: number | null; isBinary?: boolean }[];
  /** Null when list response has no detail metrics (never invent 0). */
  hotspotsCrossed: number | null;
  testsRun: number | null;
  flakes: number | null;
  risk: UiRiskLevel;
  signature?: string;
  publicKey?: string;
  /** Real verification_status from the engine, not derived from testsRun. */
  verificationStatus?: string | null;
  /** Detail only. Absent on list rows. Empty array stays empty. */
  boundRuns?: BoundVerificationRun[];
  /** Detail only. Null when the detail has no bound runs. Absent on list rows. */
  boundSnapshot?: BoundSnapshot | null;
  prNumber?: number;
  prStatus?: "Open" | "Merged" | "Closed";
}

export interface Hotspot {
  id: string;
  filePath: string;
  /** Normalized risk; missing wire risk → UNKNOWN (never invent MEDIUM). */
  riskLevel: UiRiskLevel;
  riskScore: number;
  /** Null when wire omits timestamp — UI shows "—", never invents "now". */
  lastTouchedAt: string | null;
  contributor?: string;
  changeCount: number;
  rank: number;
}

export interface TrendPoint {
  date: string; // ISO date, e.g. "2026-06-15"
  score: number; // 0-100
  changes: number;
  highRiskCount: number;
}

export interface GraphNode {
  id: string;
  type: "file" | "symbol" | "change" | "ai" | "other";
  label: string;
  /** The Engine's own name for a kind that has no shape of its own. */
  kind?: string;
  /** Extra words for the details panel, such as the reason for a change. */
  note?: string;
  riskLevel?: RiskLevel;
  x?: number;
  y?: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: "depends" | "changed" | "ai-edited";
  /** The Engine's own name for the link, such as `calls`. */
  relation?: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** The Engine holds more than it sent. Absent when it did not say. */
  truncated?: boolean;
  /** Set when the stored graph must be refreshed; names the command. */
  notice?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  status: "healthy" | "warning" | "critical";
  lastScanAt: string | null;
  healthScore: number;
  validationWarnings: string[];
  changeEvidence?: EvidenceCapability;
  githubRepo?: string;
  integrationStatus?: "CONNECTED" | "DISCONNECTED" | "PENDING";
}

export type { DataSource } from "./fallback";

export interface SyncStatus {
  deviceId: string | null;
  lastExtractAt: string | null;
  lastApplyAt: string | null;
  lastRunAt: string | null;
}

export interface StatusResponse {
  /**
   * False when the counts came from a daemon event whose ledger could not be
   * read, so `pendingTransactions` / `unauditedDrift` are placeholders.
   */
  countsKnown?: boolean;
  /**
   * True when the repository was created by `ledgerful demo` (a
   * `.ledgerful/DEMO_MARKER` is present). The engine's status contract says the
   * dashboard renders a DEMO banner so synthetic repositories self-identify.
   */
  isDemo?: boolean;
  indexReady: boolean;
  graphReady: boolean;
  pendingTransactions: number;
  unauditedDrift: number;
  embeddingModelReachable: boolean;
  completionModelReachable: boolean;
  /** Absent from older daemons; the two booleans above then say everything. */
  answers?: AnswersStatus;
  embeddingState?: "not_set" | "reachable" | "unreachable";
}

/** Which model answers questions, as `GET /api/status` reports it. */
export interface AnswersStatus {
  state: "off" | "not_set" | "local" | "cloud" | "listed";
  /** The service, or the listed services in order. */
  name?: string;
  keyMissing: boolean;
}

/**
 * Narrow daemon status event pushed over `GET /api/events` (SSE).
 * CamelCase wire (utoipa / openapi DaemonEvent). No model probes / is_demo.
 */
export interface DaemonEvent {
  pendingTransactions: number;
  unauditedDrift: number;
  /**
   * False when the daemon could not open, stat or count `ledger.db`, so the two
   * counts are placeholders rather than a clean result. Absent means the daemon
   * did not say - older daemons reported zeros with no such signal at all.
   */
  countsKnown?: boolean;
  indexReady: boolean;
  graphReady: boolean;
}

export interface UserSession {
  id: string;
  name: string;
  email: string;
  role?: "admin" | "member" | "viewer";
  avatarUrl?: string;
}

export interface ComplianceSummary {
  totalSigned: number;
  // The E2 backend returns only `totalSigned`, `validityPercent`,
  // `lastAuditAt`, and `hotspotDeltaPercent`. The count breakdown and ADR
  // fields are mock-only; mark them optional so the live contract type-checks
  // while mock-fallback mode can still render the richer cards.
  validCount?: number;
  invalidCount?: number;
  skippedCount?: number;
  validityPercent: number;
  lastAuditAt?: string | null;
  oldestUnaddressedAdr?: AdrEntry;
  hotspotDeltaPercent?: number | null;
}

export interface SignatureEntry {
  txId: string;
  entity: string;
  summary: string;
  committedAt: string;
  status: "VALID" | "INVALID" | "SKIPPED";
  category: string;
  /** Start of the stored public key. Null without a key; missing from older servers. */
  signerFingerprint?: string | null;
  /** Whether the key is one of the trusted keys. Says nothing about the signature. */
  signerKnown?: boolean | null;
}

export interface AdrEntry {
  id: string;
  title: string;
  createdAt: string;
  status: "PROPOSED" | "ACCEPTED" | "DEPRECATED" | "SUPERSEDED";
}

export interface VerificationHealth {
  status: "HEALTHY" | "DEGRADED" | "FAILING";
  // The backend emits `null` when no verification runs exist (dashboard
  // empty state). Render must guard against null before formatting.
  lastRunAt: string | null;
  message?: string;
}

export interface VerificationTrendPoint {
  date: string;
  passed: number;
  failed: number;
}

export interface VerificationStep {
  id: string;
  name: string;
  lastRunAt: string;
  averageDurationMs: number;
  passRatePercent: number;
  recentFailures: number;
}

