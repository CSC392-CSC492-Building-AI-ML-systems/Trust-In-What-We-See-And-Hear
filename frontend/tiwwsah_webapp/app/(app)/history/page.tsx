// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { CallHistory } from "@/components/call-history";
import { Suspense } from "react";

export default function HistoryPage() {
  return <Suspense fallback={null}><CallHistory /></Suspense>;
}

