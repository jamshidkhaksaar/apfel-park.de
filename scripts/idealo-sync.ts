/**
 * Sync the shop's ready, in-stock products to idealo (Partner Web Service v2).
 *
 *   npm run idealo:sync                 # dry run: prints what would change
 *   IDEALO_SYNC_ENABLED=1 npm run idealo:sync           # live writes
 *   IDEALO_SYNC_ENABLED=1 npm run idealo:sync -- --sku <sku> [--sku <sku>]
 *
 * Needs IDEALO_CLIENT_ID and IDEALO_CLIENT_SECRET (and DATABASE_URL) in the
 * environment. idealo has no sandbox, so live writes change the real listing.
 */
import { syncIdealoOffers } from "../src/lib/marketplaces/idealo";

const args = process.argv.slice(2);
const onlySkus: string[] = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--sku" && args[index + 1]) onlySkus.push(args[(index += 1)]);
}
const dryRun = args.includes("--dry-run") || process.env.IDEALO_SYNC_ENABLED !== "1";

const main = async (): Promise<void> => {
  const result = await syncIdealoOffers({ dryRun, onlySkus });
  console.log(`[idealo] mode: ${result.dryRun ? "DRY RUN (nothing sent)" : "LIVE"}`);
  console.log(`[idealo] offers ready: ${result.offers.length}, skipped: ${result.skipped.length}`);
  for (const offer of result.offers) {
    console.log(`  + ${offer.sku}  ${offer.price} EUR  ${offer.conditionType}  ${offer.title}`);
  }
  for (const item of result.skipped) console.log(`  - ${item.sku}  ${item.title}  (${item.reason})`);
  if (result.dryRun) {
    console.log(`[idealo] would delete: ${result.deleted.length}`);
  } else {
    console.log(`[idealo] upserted: ${result.upserted.length}, deleted: ${result.deleted.length}, failed: ${result.failed.length}`);
  }
  for (const failure of result.failed) console.error(`  ! ${failure.sku}: ${failure.error}`);
  if (result.failed.length > 0) process.exitCode = 1;
};

main()
  .catch((error: unknown) => {
    console.error(`[idealo] sync failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  // The shared pg pool keeps the event loop alive; exit explicitly.
  .finally(() => process.exit(process.exitCode ?? 0));
