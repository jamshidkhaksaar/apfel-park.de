import type { NextRequest } from "next/server";

import {
  extractBearerToken,
  getMobileOrderReceiptById,
  isUuid,
  mobileError,
  mobileJson,
  verifyMobileReceiptToken,
} from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id: rawId } = await context.params;
  const orderId = rawId.trim();
  if (!isUuid(orderId)) {
    return mobileError("UNAUTHORIZED", "Zugriff auf diese Bestellung ist nicht autorisiert.", 401);
  }

  const token = extractBearerToken(request.headers);
  if (!verifyMobileReceiptToken(token, orderId)) {
    return mobileError("UNAUTHORIZED", "Zugriff auf diese Bestellung ist nicht autorisiert.", 401);
  }

  try {
    const order = await getMobileOrderReceiptById(orderId);
    if (!order) {
      return mobileError("ORDER_NOT_FOUND", "Bestellung wurde nicht gefunden.", 404);
    }

    return mobileJson({ ok: true, order }, { cache: "private" });
  } catch (error) {
    console.error("GET /api/mobile/v1/orders/[id] failed:", error);
    return mobileError("ORDER_LOAD_FAILED", "Bestellstatus konnte nicht geladen werden.", 500);
  }
}
