import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { error: "Test Automation Sandbox is disabled in production." },
    { status: 403 }
  );
}
