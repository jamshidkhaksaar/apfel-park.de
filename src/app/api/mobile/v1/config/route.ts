import { getMobileShopConfig, mobileJson } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = await getMobileShopConfig();
  return mobileJson({ ok: true, config }, { cache: "public" });
}
