import { NextRequest, NextResponse } from "next/server";

import { isUuid, MOBILE_CACHE_PRIVATE } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const orderId = (params.get("order_id") ?? "").trim();
  const paypalOrderId = (params.get("token") ?? params.get("paypal_order_id") ?? "").trim();
  const status = params.get("status") === "cancelled" ? "cancelled" : "approved";

  const target = new URL("apfelpark://checkout/paypal-return");
  if (isUuid(orderId)) target.searchParams.set("order_id", orderId);
  if (paypalOrderId && /^[a-zA-Z0-9_-]{4,128}$/.test(paypalOrderId)) {
    target.searchParams.set("paypal_order_id", paypalOrderId);
  }
  target.searchParams.set("status", status);

  const response = NextResponse.redirect(target.toString(), 302);
  response.headers.set("Cache-Control", MOBILE_CACHE_PRIVATE);
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
