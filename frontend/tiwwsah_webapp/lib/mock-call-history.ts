export type CallOutcome = "recognized_scam" | "partially_complied" | "fully_complied" | "inconclusive";

export type CallSummary = {
  outcome: CallOutcome;
  score: number | null;
  summary: string;
  did_well: string[];
  to_improve: string[];
  red_flags_noticed: string[];
  red_flags_missed: string[];
  sensitive_info_shared: boolean;
  duration_seconds: number | null;
};

export type MockCallHistoryItem = {
  id: string;
  callerName: string;
  scenarioTitle: string;
  difficulty: "easy" | "medium" | "hard";
  startedAt: number;
  endedAt: number;
  summary: CallSummary;
};

const STORAGE_KEY = "safecall:mock-call-history";

export function readMockCallHistory(): MockCallHistoryItem[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    return Array.isArray(stored) ? stored as MockCallHistoryItem[] : [];
  } catch {
    return [];
  }
}

export function saveMockCallHistoryItem(item: MockCallHistoryItem) {
  const existing = readMockCallHistory().filter((call) => call.id !== item.id);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify([item, ...existing].slice(0, 100)));
  window.dispatchEvent(new Event("mock-call-history-updated"));
}
