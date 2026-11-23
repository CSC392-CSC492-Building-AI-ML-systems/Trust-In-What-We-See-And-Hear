import { NextResponse } from "next/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const mockApiUrl = process.env.NEXT_PUBLIC_MOCK_CALL_API_URL?.replace(/\/$/, "");
  if (!mockApiUrl) {
    return NextResponse.json(
      { detail: { code: "mock_not_configured", message: "The mock call server is not configured." } },
      { status: 503 },
    );
  }

  const { id } = await params;
  try {
    const response = await fetch(`${mockApiUrl}/api/v1/calls/${encodeURIComponent(id)}`, {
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
