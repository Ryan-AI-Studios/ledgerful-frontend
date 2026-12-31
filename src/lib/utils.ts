import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { buildApiUrlForBase, resolveApiBase } from "./api-base";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

let inMemoryToken: string | null = null;
let authGeneration = 0;

export function getAuthGeneration(): number {
  return authGeneration;
}

export function resetInMemoryToken(): void {
  inMemoryToken = null;
  authGeneration++;
}

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return inMemoryToken;
}

export function setAuthToken(token: string): void {
  inMemoryToken = token;
  authGeneration++;
}

export function buildApiUrl(
  path: string,
  params?: Record<string, string | undefined>,
): string {
  // Browser default: the serving origin (works for embedded/custom loopback
  // ports without Next.js rewrites). Non-browser default: local daemon.
  // Explicit NEXT_PUBLIC_LEDGERFUL_API_URL still overrides, including base path.
  return buildApiUrlForBase(resolveApiBase(), path, params);
}

export function formatRelativeTime(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - d.getTime()) / 1000);

  // Fallback for future dates or very old dates
  if (diffInSeconds < 0) return "in the future";
  
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

  if (diffInSeconds < 60) return "just now";
  if (diffInSeconds < 3600) return rtf.format(-Math.floor(diffInSeconds / 60), "minute");
  if (diffInSeconds < 86400) return rtf.format(-Math.floor(diffInSeconds / 3600), "hour");
  if (diffInSeconds < 2592000) return rtf.format(-Math.floor(diffInSeconds / 86400), "day");
  if (diffInSeconds < 31536000) return rtf.format(-Math.floor(diffInSeconds / 2592000), "month");
  return rtf.format(-Math.floor(diffInSeconds / 31536000), "year");
}

export function formatTimeAgo(date: Date | string): string {
  return formatRelativeTime(date);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) {
    return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}

/** The daemon writes "unknown" when an entry holds no author; that is not a name. */
export function isAuthorRecorded(author: string): boolean {
  return author !== "" && author !== "unknown";
}

export function authorLabel(author: string): string {
  return isAuthorRecorded(author) ? author : "Not recorded";
}
