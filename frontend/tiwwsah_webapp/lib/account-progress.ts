"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { apiFetch } from "@/lib/api-fetch";

const API_URL = process.env.NEXT_PUBLIC_API_URL;

export type AccountProgress = "needs_onboarding" | "needs_verification" | "ready";

/** Reads backend-owned account state and returns the next required app step. */
export async function getAccountProgress(): Promise<AccountProgress> {
  if (!API_URL) throw new Error("NEXT_PUBLIC_API_URL is not configured.");

  const response = await apiFetch(`${API_URL}/api/v1/users/me`, "GET");
  if (response.status === 404) return "needs_onboarding";
  if (!response.ok) throw new Error("Unable to check account setup.");

  const profile = await response.json() as { verified?: unknown };
  return profile.verified === true ? "ready" : "needs_verification";
}

export function accountProgressPath(progress: AccountProgress): string {
  if (progress === "needs_onboarding") return "/onboarding/privacy";
  if (progress === "needs_verification") return "/verify-identity";
  return "/dashboard";
}
