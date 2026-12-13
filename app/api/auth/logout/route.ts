import { NextResponse } from "next/server";
import { clearAuthCookie } from "@/lib/http";

export async function POST(request: Request) {
  const res = NextResponse.json({ ok: true });
  clearAuthCookie(res, request);
  return res;
}
