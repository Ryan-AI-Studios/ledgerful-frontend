import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const state = vi.hoisted(() => ({ isDemo: false, isDaemonOffline: false }));

vi.mock("@/lib/DaemonStatusContext", () => ({
  useDaemonStatus: () => state.isDaemonOffline,
  useDaemonStatusDetail: () => state,
}));

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("../TopNav", () => ({ TopNav: () => null }));
vi.mock("../Sidebar", () => ({ Sidebar: () => null }));

import { PageLayout } from "../PageLayout";

describe("PageLayout", () => {
  beforeEach(() => {
    state.isDemo = false;
    state.isDaemonOffline = false;
  });

  it("renders the demo banner above the page body for a synthetic repository", () => {
    state.isDemo = true;
    render(
      <PageLayout title="Dashboard">
        <p>body</p>
      </PageLayout>,
    );

    expect(screen.getByRole("note")).toHaveTextContent("Demo repository.");
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  });

  it("does not render the demo banner for a normal repository", () => {
    render(
      <PageLayout title="Dashboard">
        <p>body</p>
      </PageLayout>,
    );

    expect(screen.queryByRole("note")).toBeNull();
  });
});
