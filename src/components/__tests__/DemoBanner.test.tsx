import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const state = vi.hoisted(() => ({ isDemo: false, isDaemonOffline: false }));

vi.mock("@/lib/DaemonStatusContext", () => ({
  useDaemonStatusDetail: () => state,
}));

import { DemoBanner } from "../DemoBanner";

describe("DemoBanner", () => {
  beforeEach(() => {
    state.isDemo = false;
    state.isDaemonOffline = false;
  });

  it("identifies a synthetic repository created by ledgerful demo", () => {
    state.isDemo = true;
    render(<DemoBanner />);

    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("Demo repository.");
    expect(banner).toHaveTextContent("ledgerful demo");
    expect(banner).toHaveTextContent("synthetic data");
  });

  it("renders nothing for a normal repository", () => {
    const { container } = render(<DemoBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("defers to the offline banner while the daemon is unreachable", () => {
    state.isDemo = true;
    state.isDaemonOffline = true;
    const { container } = render(<DemoBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});
