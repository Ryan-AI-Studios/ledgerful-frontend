import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { HeroCard } from "../HeroCard";
import type { ProjectHealth } from "@/lib/types";

const baseHealth: ProjectHealth = {
  score: 100,
  delta: 0,
  gateClean: true,
  driftCount: 0,
  pendingCount: 0,
  currentRisk: "LOW",
  scoreDerived: true,
};

describe("HeroCard", () => {
  it("renders a clean posture when the counts are known", () => {
    render(<HeroCard health={baseHealth} />);
    expect(screen.getByText("100")).toBeInTheDocument();
    expect(screen.getByText("/ 100")).toBeInTheDocument();
    expect(screen.getByText("Yes")).toBeInTheDocument();
  });

  it("never presents unknown counts as a clean posture", () => {
    render(<HeroCard health={{ ...baseHealth, countsKnown: false }} />);

    // No score headline and no clean gate label.
    expect(screen.queryByText("100")).toBeNull();
    expect(screen.queryByText("/ 100")).toBeNull();
    expect(screen.queryByText("Yes")).toBeNull();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    // Drift and Pending render an em dash rather than a placeholder zero (the
    // third one is the score headline).
    expect(screen.getAllByText("\u2014").length).toBeGreaterThanOrEqual(2);

    const card = screen.getByLabelText(/project health/i);
    expect(card.getAttribute("aria-label")).toMatch(/unavailable/i);
  });
});
