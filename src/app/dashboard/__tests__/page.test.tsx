import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type DashboardPage from "../page";
import type { DataSource } from "@/lib/fallback";
import type { Project } from "@/lib/types";

vi.mock("@/lib/DaemonStatusContext", () => ({
  useDaemonStatus: () => false,
  useDaemonStatusDetail: () => ({
    isDaemonOffline: false,
    transport: "idle" as const,
    latestEvent: null,
    sseState: null,
  }),
  DaemonStatusProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// PageLayout -> TopNav -> UserMenu fetches the session and renders its own data badge.
vi.mock("@/components/PageLayout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => children,
}));

// The modal calls dialog.close() on mount; the wizard is irrelevant to the gate.
vi.mock("@/components/ExplainScoreModal", () => ({ ExplainScoreModal: () => null }));
vi.mock("@/components/OnboardingWizard", () => ({ OnboardingWizard: () => null }));

const base = {
  path: "C:\\dev\\repo",
  status: "healthy" as const,
  healthScore: 100,
  validationWarnings: [] as string[],
};
const unscannedRoot: Project = { ...base, id: "repo", name: "repo", lastScanAt: null };
const scannedRoot: Project = { ...base, id: "repo", name: "repo", lastScanAt: "2026-12-14T10:00:00Z" };
const sibling: Project = { ...base, id: "sibling", name: "sibling", lastScanAt: null };
const fakeScanned: Project = { ...base, id: "repo", name: "repo", lastScanAt: "2d ago" };

function snapshotBody(overrides: Record<string, unknown> = {}) {
  return {
    project_id: "repo",
    overall_risk: "low",
    pending_transactions: 0,
    unaudited_drift: 0,
    indexed_documents: 0,
    graph_nodes: 0,
    graph_edges: 0,
    last_audit: null,
    top_hotspots: [],
    recent_changes: [],
    ...overrides,
  };
}

const wireChange = {
  id: "c1",
  path: "src/a.ts",
  status: "modified",
  summary: "Touch a",
  author: "alice",
  timeAgo: "2h ago",
  fileCount: 1,
  additions: 1,
  deletions: 0,
  risk: "low",
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response;
}

function installFetch(reply: () => Promise<Response>) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes("/api/snapshot")) {
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }
    return reply();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function snapshotCalls(fetchMock: ReturnType<typeof installFetch>): number {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/snapshot")).length;
}

async function renderDashboard(opts: {
  project: Project;
  allProjects: Project[];
  projectsSource: DataSource;
}) {
  vi.doMock("@/lib/ProjectContext", () => ({
    useProject: () => ({
      project: opts.project,
      setProject: vi.fn(),
      allProjects: opts.allProjects,
      isLoaded: true,
      projectsSource: opts.projectsSource,
      loadError: null,
    }),
  }));
  const { default: Page } = (await import("../page")) as { default: typeof DashboardPage };
  return render(<Page />);
}

describe("DashboardPage home state", () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
    localStorage.setItem("ledgerful:onboarding-completed", "true");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("shows the first-run panel for a repository that was never scanned", async () => {
    installFetch(() => Promise.resolve(jsonResponse(200, snapshotBody())));
    await renderDashboard({ project: unscannedRoot, allProjects: [unscannedRoot], projectsSource: "live" });
    await screen.findByLabelText("Data source: live");
    expect(screen.getByText("No data yet")).toBeInTheDocument();
  });

  it("shows recent changes for a scanned repository with recent activity", async () => {
    installFetch(() => Promise.resolve(jsonResponse(200, snapshotBody({ recent_changes: [wireChange] }))));
    await renderDashboard({ project: scannedRoot, allProjects: [scannedRoot], projectsSource: "live" });
    await screen.findByLabelText("Data source: live");
    expect(await screen.findByText("src/a.ts")).toBeInTheDocument();
    expect(screen.queryByText("No data yet")).toBeNull();
  });

  it("shows the hero and the quiet sentence for a scanned repository with only old changes", async () => {
    installFetch(() => Promise.resolve(jsonResponse(200, snapshotBody())));
    await renderDashboard({ project: scannedRoot, allProjects: [scannedRoot], projectsSource: "live" });
    await screen.findByLabelText("Data source: live");
    expect(screen.queryByText("No data yet")).toBeNull();
    expect(screen.getByText("No changes in the last 7 days.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Project health: 100 out of 100/ })).toBeInTheDocument();
  });

  it("does not show the first-run panel when a sibling is selected and another live project has a scan record", async () => {
    installFetch(() => Promise.resolve(jsonResponse(200, snapshotBody())));
    await renderDashboard({ project: sibling, allProjects: [scannedRoot, sibling], projectsSource: "live" });
    await screen.findByLabelText("Data source: live");
    expect(screen.queryByText("No data yet")).toBeNull();
    expect(screen.getByText("No changes in the last 7 days.")).toBeInTheDocument();
  });

  it("keeps the first-run panel when the only scan time comes from the mock project list", async () => {
    installFetch(() => Promise.resolve(jsonResponse(200, snapshotBody())));
    await renderDashboard({ project: fakeScanned, allProjects: [fakeScanned], projectsSource: "mock" });
    await screen.findByLabelText("Data source: live");
    expect(screen.getByText("No data yet")).toBeInTheDocument();
  });

  const rethrown: Array<{ label: string; reply: () => Promise<Response> }> = [
    { label: "HTTP 400 with a JSON error body", reply: () => Promise.resolve(jsonResponse(400, { message: "bad request" })) },
    { label: "HTTP 400 with a null body", reply: () => Promise.resolve(jsonResponse(400, null)) },
    { label: "HTTP 200 with a valid JSON body that is not an object", reply: () => Promise.resolve(jsonResponse(200, null)) },
  ];
  it.each(rethrown)("shows the error panel with Retry, not the first-run panel, for $label", async ({ reply }) => {
    installFetch(reply);
    await renderDashboard({ project: scannedRoot, allProjects: [scannedRoot], projectsSource: "live" });
    expect(await screen.findByText("Failed to load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("No data yet")).toBeNull();
  });

  const fallbackFailures: Array<{ label: string; reply: () => Promise<Response> }> = [
    { label: "a network TypeError", reply: () => Promise.reject(new TypeError("Failed to fetch")) },
    { label: "HTTP 503", reply: () => Promise.resolve(jsonResponse(503, {})) },
  ];
  it.each(fallbackFailures)("falls back to the mock badge and never shows the first-run panel on $label", async ({ reply }) => {
    installFetch(reply);
    await renderDashboard({ project: unscannedRoot, allProjects: [unscannedRoot], projectsSource: "live" });
    await screen.findByLabelText("Data source: mock");
    expect(screen.queryByText("No data yet")).toBeNull();
  });

  it("does not show the quiet sentence or the first-run panel while the snapshot is loading", async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    installFetch(() => gate);
    await renderDashboard({ project: scannedRoot, allProjects: [scannedRoot], projectsSource: "live" });
    expect(screen.getByRole("heading", { name: "Recent Changes (7d)" })).toBeInTheDocument();
    expect(screen.queryByText("No changes in the last 7 days.")).toBeNull();
    expect(screen.queryByText("No data yet")).toBeNull();
    await act(async () => {
      release(jsonResponse(200, snapshotBody()));
    });
    expect(await screen.findByText("No changes in the last 7 days.")).toBeInTheDocument();
  });

  it("cancels the empty-list timer of a page that is gone", async () => {
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const { unmount } = await renderDashboard({ project: unscannedRoot, allProjects: [], projectsSource: "live" });
    const call = set.mock.calls.findIndex(([handler]) => String(handler).includes('"empty"'));
    expect(call).toBeGreaterThanOrEqual(0);
    unmount();
    expect(clear).toHaveBeenCalledWith(set.mock.results[call].value);
    set.mockRestore();
    clear.mockRestore();
  });

  it("fetches the snapshot exactly once on mount", async () => {
    const fetchMock = installFetch(() => Promise.resolve(jsonResponse(200, snapshotBody())));
    await renderDashboard({ project: scannedRoot, allProjects: [scannedRoot], projectsSource: "live" });
    await screen.findByLabelText("Data source: live");
    expect(snapshotCalls(fetchMock)).toBe(1);
  });
});

describe("DashboardPage while the project list loads", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/ProjectContext");
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
    localStorage.setItem("ledgerful:onboarding-completed", "true");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const wireProject = {
    id: "repo",
    name: "repo",
    path: base.path,
    status: "healthy",
    last_scan_at: "2026-12-14T10:00:00Z",
    health_score: 100,
    validation_warnings: [],
  };

  /** The real provider, so the list really goes from empty to loaded. */
  async function renderWithProvider(projects: unknown[]) {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/api/projects")) {
          await gate;
          return jsonResponse(200, projects);
        }
        return jsonResponse(200, snapshotBody());
      }),
    );
    const { setAuthToken } = await import("@/lib/utils");
    setAuthToken("test-token");
    const { ProjectProvider } = await import("@/lib/ProjectContext");
    const { default: Page } = (await import("../page")) as { default: typeof DashboardPage };
    render(
      <ProjectProvider>
        <Page />
      </ProjectProvider>,
    );
    // Long enough for a zero-delay timer to run while the list is still loading.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    return release;
  }

  it("does not show the first-run panel before the list has loaded", async () => {
    const release = await renderWithProvider([wireProject]);
    expect(screen.queryByText("No data yet")).toBeNull();
    await act(async () => release());
    expect(await screen.findByText("No changes in the last 7 days.")).toBeInTheDocument();
    expect(screen.queryByText("No data yet")).toBeNull();
  });

  it("still shows the first-run panel when the loaded list is empty", async () => {
    const release = await renderWithProvider([]);
    expect(screen.queryByText("No data yet")).toBeNull();
    await act(async () => release());
    expect(await screen.findByText("No data yet")).toBeInTheDocument();
  });
});
