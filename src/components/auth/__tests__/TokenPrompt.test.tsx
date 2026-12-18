import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TokenPrompt } from "../TokenPrompt";
import { getAuthToken, resetInMemoryToken } from "@/lib/utils";

describe("TokenPrompt destination disclosure", () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;

  beforeEach(() => {
    resetInMemoryToken();
    delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
  });

  afterEach(() => {
    resetInMemoryToken();
    vi.unstubAllGlobals();
    if (originalApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
    } else {
      process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = originalApiUrl;
    }
  });

  function enterTokenAndSubmit(token: string) {
    fireEvent.change(screen.getByPlaceholderText("Auth token"), {
      target: { value: token },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  }

  it("identifies the same-origin default destination before manual submission", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const onAuthed = vi.fn();

    render(<TokenPrompt onAuthed={onAuthed} />);

    const destination = screen.getByTestId("auth-destination");
    expect(destination).toHaveAttribute("data-destination-kind", "same-origin-default");
    expect(destination).toHaveTextContent(window.location.origin);
    expect(destination).toHaveTextContent(/this dashboard's origin/i);

    enterTokenAndSubmit("synthetic-prompt-token");
    expect(getAuthToken()).toBe("synthetic-prompt-token");
    expect(onAuthed).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("distinguishes an explicit same-origin standalone destination from the default", () => {
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = `${window.location.origin}/ledgerful/`;

    render(<TokenPrompt />);

    const destination = screen.getByTestId("auth-destination");
    expect(destination).toHaveAttribute("data-destination-kind", "configured-same-origin");
    expect(destination).toHaveTextContent(`${window.location.origin}/ledgerful`);
    expect(destination).toHaveTextContent(/configured API destination/i);
  });

  it("shows a different configured origin before accepting a manually entered token", () => {
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "https://daemon.example:7443/ledgerful/";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const onAuthed = vi.fn();

    render(<TokenPrompt onAuthed={onAuthed} />);

    const destination = screen.getByTestId("auth-destination");
    expect(destination).toHaveAttribute("data-destination-kind", "configured-cross-origin");
    expect(destination).toHaveTextContent("https://daemon.example:7443/ledgerful");
    expect(destination).toHaveTextContent(window.location.origin);
    expect(destination).toHaveTextContent(/not to this page's origin/i);

    enterTokenAndSubmit("synthetic-standalone-token");
    expect(getAuthToken()).toBe("synthetic-standalone-token");
    expect(onAuthed).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fails closed on a malformed configured destination and explains the fix", () => {
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "not a url";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const onAuthed = vi.fn();

    render(<TokenPrompt onAuthed={onAuthed} />);

    const destination = screen.getByTestId("auth-destination");
    expect(destination).toHaveAttribute("data-destination-kind", "invalid");
    expect(destination).toHaveTextContent(/NEXT_PUBLIC_LEDGERFUL_API_URL/);
    expect(destination).toHaveTextContent(/rebuild/i);

    enterTokenAndSubmit("synthetic-rejected-token");
    expect(getAuthToken()).toBeNull();
    expect(onAuthed).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/Token not accepted/i)).toBeInTheDocument();
  });
});
