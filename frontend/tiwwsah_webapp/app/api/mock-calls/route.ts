import { NextResponse } from "next/server";

export async function POST() {
  const mockApiUrl = process.env.NEXT_PUBLIC_MOCK_CALL_API_URL?.replace(/\/$/, "");
  if (!mockApiUrl) {
    return NextResponse.json(
      { detail: { code: "mock_not_configured", message: "The mock call server is not configured." } },
      { status: 503 },
    );
  }

  try {
    const response = await fetch(`${mockApiUrl}/api/v1/calls`, {
      method: "POST",
      cache: "no-store",
    });
    const body = await response.text();
    return new NextResponse(body, {
      status: response.status,
      headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json(
      { detail: { code: "mock_unavailable", message: "Unable to reach the mock call server." } },
      { status: 503 },
    );
  }
}
