import { describe, it, expect, vi, beforeEach, Mock } from "vitest";
import { fetchComplianceSummary, fetchSignatureEntries } from "../api/compliance";
import { fetchComplianceSummary as fetchComplianceSummaryData } from "../compliance-data";
import { apiGet } from "../api";

vi.mock("../api", () => ({
  apiGet: vi.fn(),
  ApiError: class extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

describe("Compliance API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetchComplianceSummary calls the correct endpoint", async () => {
    (apiGet as Mock).mockResolvedValueOnce({});
    await fetchComplianceSummary();
    expect(apiGet).toHaveBeenCalledWith("/compliance/summary");
  });

  it("fetchSignatureEntries calls the correct endpoint", async () => {
    (apiGet as Mock).mockResolvedValueOnce([]);
    await fetchSignatureEntries();
    expect(apiGet).toHaveBeenCalledWith("/compliance/signatures");
  });

  it("fetchSignatureEntries keeps the signer key, and its absence", async () => {
    const entry = { txId: "t", entity: "e", summary: "s", committedAt: "c", status: "VALID", category: "FEATURE" };
    (apiGet as Mock).mockResolvedValueOnce([
      { ...entry, signerFingerprint: "7a3f9c1e5b2d8046", signerKnown: true },
      entry,
    ]);
    const [known, older] = await fetchSignatureEntries();
    expect(known).toMatchObject({ signerFingerprint: "7a3f9c1e5b2d8046", signerKnown: true });
    expect(older.signerFingerprint).toBeUndefined();
  });
});

describe("Compliance Data Logic", () => {
  it("fetchComplianceSummaryData returns live data with source", async () => {
    const mockSummary = { validityPercent: 95 };
    (apiGet as Mock).mockResolvedValueOnce(mockSummary);
    const result = await fetchComplianceSummaryData();
    expect(result.source).toBe("live");
    expect(result.data.validityPercent).toBe(95);
  });

  it("fetchComplianceSummaryData falls back to mock with source", async () => {
    const { ApiError } = await import("../api");
    (apiGet as Mock).mockRejectedValueOnce(new ApiError(500, "Timeout"));
    const result = await fetchComplianceSummaryData();
    expect(result.source).toBe("mock");
    expect(result.data).toHaveProperty("validityPercent");
  });
});
