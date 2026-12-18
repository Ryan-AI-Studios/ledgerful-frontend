import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RecentChanges } from "../RecentChanges";
import type { RecentChange } from "@/lib/types";

const change: RecentChange = {
  id: "c1",
  filePath: "src/a.ts",
  summary: "Touch a",
  author: "alice",
  timeAgo: "2h ago",
  fileCount: 1,
  risk: "LOW",
};

describe("RecentChanges", () => {
  it("shows the quiet sentence and the Changes-page hint when empty and not loading", () => {
    render(<RecentChanges changes={[]} />);
    expect(screen.getByText("No changes in the last 7 days.")).toBeInTheDocument();
    expect(
      screen.getByText("Older activity is on the Changes page, where the window can be widened."),
    ).toBeInTheDocument();
    expect(screen.getByText("0 shown")).toBeInTheDocument();
  });

  it("shows neither the quiet sentence, the hint nor the count while loading", () => {
    render(<RecentChanges changes={[]} loading />);
    expect(screen.queryByText("No changes in the last 7 days.")).toBeNull();
    expect(screen.queryByText(/Older activity is on the Changes page/)).toBeNull();
    expect(screen.queryByText(/shown$/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Recent Changes (7d)" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View all changes/ })).toBeInTheDocument();
  });

  it("renders rows and the count, and no quiet copy, when there are changes", () => {
    render(<RecentChanges changes={[change]} />);
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("Touch a")).toBeInTheDocument();
    expect(screen.getByText("1 shown")).toBeInTheDocument();
    expect(screen.queryByText("No changes in the last 7 days.")).toBeNull();
    expect(screen.queryByText(/Older activity is on the Changes page/)).toBeNull();
  });
});
