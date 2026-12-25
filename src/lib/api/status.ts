import { apiGet } from "../api";
import type { AnswersStatus, StatusResponse } from "@/lib/types";
import type { ExtractResponse } from "./contract-types";

type StatusWire = ExtractResponse<"/api/status", "get">;

// The new fields are read as unknown: a wrong type or value counts as absent.
function decodeAnswers(value: unknown): AnswersStatus | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { state, name, key_missing } = value as Record<string, unknown>;
  if (state !== "off" && state !== "not_set" && state !== "local" && state !== "cloud" && state !== "listed") {
    return undefined;
  }
  const text = typeof name === "string" ? name.trim() : "";
  return { state, ...(text ? { name: text } : {}), keyMissing: key_missing === true };
}

function decodeEmbeddingState(value: unknown): StatusResponse["embeddingState"] {
  return value === "not_set" || value === "reachable" || value === "unreachable" ? value : undefined;
}

export async function fetchStatus(): Promise<StatusResponse> {
  const data = await apiGet<StatusWire>("/status");
  if (!data || typeof data !== "object") {
    throw new Error("Invalid status response: expected object");
  }
  const extra = data as { answers?: unknown; embedding_state?: unknown };
  const answers = decodeAnswers(extra.answers);
  const embeddingState = decodeEmbeddingState(extra.embedding_state);
  return {
    ...(answers ? { answers } : {}),
    ...(embeddingState ? { embeddingState } : {}),
    indexReady: data.index_ready,
    graphReady: data.graph_ready,
    pendingTransactions: data.pending_transactions,
    unauditedDrift: data.unaudited_drift,
    embeddingModelReachable: data.embedding_model_reachable,
    completionModelReachable: data.completion_model_reachable,
    isDemo: data.is_demo,
  };
}
