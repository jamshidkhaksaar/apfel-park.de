import TelegramProductSubmissions, { type TelegramSubmissionView } from '@/components/admin/TelegramProductSubmissions';
import TelegramSubmissionToasts from '@/components/admin/TelegramSubmissionToasts';
import PublishApprovalsPanel from '@/components/admin/PublishApprovalsPanel';
import { listDraftProductsForBatchApproval, listPublishApprovals } from '@/lib/telegram-products/publish-approval';
import { listTelegramSubmissions } from '@/lib/telegram-products/repository';
import CatalogStockSummary from "@/components/admin/CatalogStockSummary";
import ProductDeleteButton from "@/components/admin/ProductDeleteButton";
import BlackFridayDiscountEditor from "@/components/admin/BlackFridayDiscountEditor";
import GroupedProductCatalog from "@/components/admin/GroupedProductCatalog";
import HoverImagePreview from "@/components/admin/HoverImagePreview";
import ScanSearchInput from "@/components/admin/ScanSearchInput";
import SidebarSpaceToggle from "@/components/admin/SidebarSpaceToggle";
import { loadGroupedCatalog } from "@/lib/admin-grouped-catalog";
import { getBlackFridaySelection } from "@/lib/black-friday-selection";
import { isBlackFridayAdminActive } from "@/lib/seasonal-theme-server";
import { catalogStockSummary } from "@/lib/catalog-stock-summary";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";

import tableStyles from "@/components/admin/ProductCatalogTable.module.css";
import ProductDeactivateButton from "@/components/admin/ProductDeactivateButton";
import AdminFilterForm from "@/components/admin/AdminFilterForm";
import ProductTipsBadge from "@/components/admin/ProductTipsBadge";
import { readBatteryHealthRange } from "@/lib/product-offer-options";
import { productMissingData } from "@/lib/product-missing-data";
import { inventoryProductDetails } from "@/lib/inventory-product-details";
import type { ChannelVariantFacts, ProductIdentifierStatus } from '@/lib/product-channel-readiness';
import AdminProductIntakeQueue from "@/components/admin/AdminProductIntakeQueue";
import AdminShell from "@/components/admin/AdminShell";
import AdminListMemory from "@/components/admin/AdminListMemory";
import { withAdminListReturnTo } from "@/lib/admin-list-navigation";
import ProductIntakeWizard from "@/components/admin/ProductIntakeWizard";
import ProductsHistoryPanel from "@/components/admin/ProductsHistoryPanel";
import ProductsWorkspaceTabs from "@/components/admin/ProductsWorkspaceTabs";
import { canManageProducts } from "@/lib/admin-auth";
import { getAdminDictionary, getAdminLocale } from "@/lib/admin-i18n-server";
import { query } from "@/lib/db";
import { isProductIntakeOwner } from "@/lib/product-intake/owner";
import { createPreviewToken } from "@/lib/product-intake/preview-token";
import { createIntakeAssetToken } from "@/lib/product-intake/asset-token";
import { getProductIntakeRunDetail, listProductIntakeRuns } from "@/lib/product-intake/repository";
import { catalogSummariesForProducts, listRecentProductRevisions } from "@/lib/product-intake/workspace-repository";
import { workspaceViewFromParam } from "@/lib/product-intake/workspace";
import { ACCESSORY_SUBCATEGORIES, PART_SUBCATEGORIES, subcategoryLabel } from "@/lib/product-subcategory";
import { readSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

type CatalogRow = {
  specs: unknown;
  import_metadata: unknown;
  energy_review_required: boolean;
  identifier_status: ProductIdentifierStatus | null;
  variants: ChannelVariantFacts[] | null;
  eprel_id: string | null;
  id: string;
  title: string;
  brand: string | null;
  model: string | null;
  sku: string | null;
  category: string;
  condition: string | null;
  price: string | number;
  stock: number | null;
  slug: string | null;
  is_active: boolean | null;
  images: string[] | null;
  subcategory: string | null;
  updated_at: string | null;
  edited_minutes_ago: number | null;
  description: string | null;
  mpn: string | null;
  gtin: string | null;
  condition_note: string | null;
  battery_health: number | null;
  has_real_product_photos: boolean | null;
  manufacturer: { name?: string; address?: string; email?: string } | null;
  eu_responsible_person: { name?: string; address?: string; email?: string } | null;
};

const EDIT_BADGE_WINDOW_MINUTES = 24 * 60;

// An edited product carries a badge for a day, then falls back to a plain
// timestamp so the column stays readable for the rest of the catalog. The age
// is measured by the database clock -- the same one that writes updated_at.
const wasJustEdited = (minutesAgo: number | null) =>
  minutesAgo !== null && minutesAgo < EDIT_BADGE_WINDOW_MINUTES;

const sinceEdit = (locale: "de" | "en", minutesAgo: number) => {
  const minutes = Math.max(0, minutesAgo);
  const format = new Intl.RelativeTimeFormat(locale === "de" ? "de-DE" : "en-US", { numeric: "auto" });
  return minutes < 60 ? format.format(-minutes, "minute") : format.format(-Math.round(minutes / 60), "hour");
};

const editedAt = (locale: "de" | "en", updatedAt: string) =>
  new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-US", { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(updatedAt),
  );

const PAGE_SIZE = 25;
const GROUP_PAGE_SIZE = 15;
const valueOf = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
const money = (locale: "de" | "en", value: string | number) =>
  new Intl.NumberFormat(locale === "de" ? "de-DE" : "en-US", { style: "currency", currency: "EUR" }).format(Number(value));

export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const [dict, locale, params, user] = await Promise.all([
    getAdminDictionary(),
    getAdminLocale(),
    searchParams,
    readSessionUser(),
  ]);
  const q = valueOf(params.q).trim().slice(0, 100);
  const category = valueOf(params.category);
  const condition = valueOf(params.condition);
  const subcategory = valueOf(params.subcategory);
  const brand = valueOf(params.brand).toLowerCase();
  const status = valueOf(params.status);
  const sort = valueOf(params.sort) || "newest";
  const requestedPage = Math.max(1, Number.parseInt(valueOf(params.page) || "1", 10) || 1);
  const view = workspaceViewFromParam(valueOf(params.view));
  // Grouped (one card per model, stock and price editable in place) is the
  // default catalog layout; the classic one-row-per-product table stays at ?layout=list.
  const layout = valueOf(params.layout) === "list" ? "list" : "grouped";
  const canManage = canManageProducts(user);
  // Cashiers get a read-only catalog; never load intake/history workspaces for them.
  if (!canManage && view !== "catalog") redirect("/admin/products");

  const CATEGORIES = ["smartphones", "tablets", "accessories", "parts", "consoles", "laptops"];
  const SUBCATEGORIES = [...new Set([...ACCESSORY_SUBCATEGORIES, ...PART_SUBCATEGORIES, ...CATEGORIES])] as readonly string[];

  // Each dropdown's options are counted with its own filter removed, so the
  // numbers show what picking that option would actually return rather than
  // what the current page already shows.
  const buildWhere = (exclude?: "brand" | "subcategory", includeOffCatalog = false) => {
    // The grouped view also lists products taken out of the shop in the
    // inventory menu (labelled "Nicht im Shop"); deleted products never show.
    const clauses: string[] = [includeOffCatalog ? "import_metadata->>'catalogDeletedAt' IS NULL" : "catalog_enabled = true"];
    const values: unknown[] = [];
    const p = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };

    if (q) {
      const i = p(`%${q}%`);
      clauses.push(`(title ILIKE ${i} OR brand ILIKE ${i} OR model ILIKE ${i} OR sku ILIKE ${i})`);
    }
    if (CATEGORIES.includes(category)) clauses.push(`category = ${p(category)}`);
    if (["new", "open_box", "used"].includes(condition)) clauses.push(`condition = ${p(condition)}`);
    if (exclude !== "subcategory" && SUBCATEGORIES.includes(subcategory)) {
      clauses.push(`subcategory = ${p(subcategory)}`);
    }
    // Matched case-insensitively: the catalog holds both "Guess" and "GUESS".
    if (exclude !== "brand" && brand) clauses.push(`lower(brand) = ${p(brand)}`);
    if (status === "active") clauses.push("is_active = true");
    if (status === "inactive") clauses.push("is_active = false");
    if (status === "out-of-stock") clauses.push("stock <= 0");

    return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", values };
  };

  const { where, values } = buildWhere();
  const brandFacet = buildWhere("brand");
  const subcategoryFacet = buildWhere("subcategory");

  const orderBy: Record<string, string> = {
    newest: "updated_at DESC",
    oldest: "created_at ASC",
    "price-asc": "price ASC",
    "price-desc": "price DESC",
    title: "title ASC",
  };
  const [countResult, brandResult, subcategoryResult, stockSummary] = await Promise.all([
    query(`SELECT COUNT(*)::int AS total FROM products ${where}`, values),
    query(
      `SELECT min(brand) AS label, lower(brand) AS value, COUNT(*)::int AS n FROM products ${brandFacet.where}${brandFacet.where ? " AND" : " WHERE"} brand IS NOT NULL AND brand <> ''
       GROUP BY lower(brand) ORDER BY n DESC, label ASC`,
      brandFacet.values,
    ),
    query(
      `SELECT subcategory AS value, COUNT(*)::int AS n FROM products ${subcategoryFacet.where}${subcategoryFacet.where ? " AND" : " WHERE"} subcategory IS NOT NULL
       GROUP BY subcategory ORDER BY n DESC`,
      subcategoryFacet.values,
    ),
    catalogStockSummary(where, values),
  ]);
  const brandOptions = brandResult.rows as { label: string; value: string; n: number }[];
  const subcategoryOptions = subcategoryResult.rows as { value: string; n: number }[];
  const total = (countResult.rows[0] as { total?: number } | undefined)?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, pages);
  const grouped = view === "catalog" && layout === "grouped"
    ? await loadGroupedCatalog({ ...buildWhere(undefined, true), orderBy: orderBy[sort] ?? orderBy.newest, page: requestedPage, pageSize: GROUP_PAGE_SIZE })
    : null;
  values.push(PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const productsResult = await query(
    `SELECT id,title,brand,model,sku,category,condition,price,stock,slug,is_active,images,subcategory,updated_at,(extract(epoch from (now() - updated_at)) / 60)::int AS edited_minutes_ago,description,mpn,gtin,condition_note,battery_health,has_real_product_photos,manufacturer,eu_responsible_person,identifier_status,variants,specs,import_metadata,eprel_id,coalesce(import_metadata->'energyEvidenceReview'->>'status'='needs_supplier_confirmation',false) AS energy_review_required
     FROM products ${where} ORDER BY ${orderBy[sort] ?? orderBy.newest} LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  const products = productsResult.rows as CatalogRow[];
  const [campaignSelection, showBlackFriday] = await Promise.all([getBlackFridaySelection(), isBlackFridayAdminActive()]);
  const tipsByProduct = new Map(products.map((product) => [product.id, productMissingData({
    energyReviewRequired: product.energy_review_required,
    identifierStatus: product.identifier_status ?? 'unknown',
    variants: product.variants ?? [],
    eprelId: product.eprel_id ?? undefined,
    title: product.title,
    description: product.description ?? "",
    category: product.category,
    condition: product.condition ?? "new",
    conditionNote: product.condition_note ?? "",
    hasRealProductPhotos: Boolean(product.has_real_product_photos),
    brand: product.brand ?? "",
    model: product.model ?? "",
    sku: product.sku ?? "",
    mpn: product.mpn ?? "",
    gtin: product.gtin ?? "",
    price: Number(product.price),
    stock: Number(product.stock ?? 0),
    images: product.images ?? [],
    batteryHealth: product.battery_health ?? "",
    batteryHealthRange: readBatteryHealthRange(product.import_metadata, product.battery_health == null ? undefined : Number(product.battery_health)),
    manufacturer: product.manufacturer ?? undefined,
    euResponsiblePerson: product.eu_responsible_person ?? undefined,
    isActive: Boolean(product.is_active),
  })]));
  const [intakeRuns, revisions, summaries, wizardResult] = await Promise.all([
    view === "catalog" ? Promise.resolve([]) : listProductIntakeRuns(200),
    view === "history" ? listRecentProductRevisions(80) : Promise.resolve([]),
    catalogSummariesForProducts(products.map((product) => product.id), new Map()),
    view === "intake"
      ? query(`SELECT id, title, brand, model, category, condition, sku, is_active FROM products WHERE is_active = true ORDER BY title ASC LIMIT 500`)
      : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
  ]);
  const wizardProducts = (wizardResult.rows as Array<{ id: string; title: string; brand: string | null; model: string | null; category: string | null; condition: string | null; sku: string | null; is_active: boolean | null }>);
  const isOwner = isProductIntakeOwner(user);
  const telegramRows = (view === 'catalog' || view === 'approvals') ? [] : JSON.parse(JSON.stringify(await listTelegramSubmissions(view === 'history'))) as TelegramSubmissionView[];
  const pendingApprovalsCount = canManage
    ? Number((await query(`SELECT count(*)::int AS c FROM product_publish_requests WHERE status = 'pending_approval'`)).rows[0]?.c ?? 0)
    : 0;
  const [approvalRequests, approvalDrafts] =
    canManage && view === 'approvals'
      ? await Promise.all([listPublishApprovals({ limit: 40 }), listDraftProductsForBatchApproval(60)])
      : [[], []];
  const liveEnabled = process.env.PRODUCT_INTAKE_LIVE_ENABLED === "true" && process.env.PRODUCT_INTAKE_DEFAULT_MODE === "live";
  const loadedDetail = view === "intake" && intakeRuns[0] ? await getProductIntakeRunDetail(intakeRuns[0].id) : null;
  const secret = process.env.PRODUCT_INTAKE_PREVIEW_SECRET?.trim() ?? "";
  const assetSecret = process.env.PRODUCT_INTAKE_ASSET_SECRET?.trim() ?? "";
  const detail = loadedDetail && assetSecret.length >= 32
    ? {
        ...loadedDetail,
        assets: loadedDetail.assets.map((asset) => {
          if (asset.containsSensitiveIdentifiers) return asset;
          const signed = createIntakeAssetToken({ assetKey: asset.assetKey, sha256: asset.sha256 }, assetSecret);
          return { ...asset, visionUrl: `/api/integrations/product-intake/assets/${signed.token}`, visionExpiresAt: signed.expiresAt };
        }),
      }
    : loadedDetail;
  const preview = detail?.run.proposalHash && secret.length >= 32
    ? createPreviewToken({ runId: detail.run.id, proposalHash: detail.run.proposalHash }, secret)
    : null;
  const filterQuery = (() => {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (category) next.set("category", category);
    if (condition) next.set("condition", condition);
    if (subcategory) next.set("subcategory", subcategory);
    if (brand) next.set("brand", brand);
    if (status) next.set("status", status);
    if (sort) next.set("sort", sort);
    if (view !== "catalog") next.set("view", view);
    if (layout === "list") next.set("layout", "list");
    if (page > 1) next.set("page", String(page));
    return next.toString();
  })();
  const statusLabel = (status: string) => {
    const map: Record<string, string> = {
      none: dict.productsWorkspace.noRun,
      collecting: dict.productsWorkspace.collecting,
      ready: dict.productsWorkspace.ready,
      shadow: dict.productsWorkspace.shadow,
      stale: dict.productsWorkspace.stale,
      blocked: dict.productsWorkspace.blocked,
      rejected: dict.productsWorkspace.rejected,
    };
    return map[status] ?? dict.productsWorkspace.noRun;
  };
  const buildHref = (nextPage: number) => {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (category) next.set("category", category);
    if (condition) next.set("condition", condition);
    if (subcategory) next.set("subcategory", subcategory);
    if (brand) next.set("brand", brand);
    if (status) next.set("status", status);
    if (sort) next.set("sort", sort);
    if (view !== "catalog") next.set("view", view);
    if (layout === "list") next.set("layout", "list");
    next.set("page", String(nextPage));
    return `/admin/products?${next.toString()}`;
  };

  const editorHref = (id: string, hash = "") => withAdminListReturnTo(`/admin/products/${id}${hash}`, buildHref(page));

  return (
    <AdminShell title={dict.productsPage.title}>
      <AdminListMemory path="/admin/products" />
      {canManage ? <TelegramSubmissionToasts locale={locale} /> : null}
      <ProductsWorkspaceTabs locale={locale} view={view} query={filterQuery} canManage={canManage} pendingApprovalsCount={pendingApprovalsCount}>
      <div className="min-w-0 space-y-4">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] text-muted">{locale === "de" ? "PRODUKTKATALOG" : "PRODUCT CATALOG"}</p>
            <h1 className="mt-1 text-2xl font-semibold text-foreground">{canManage ? (locale === "de" ? "Produkte verwalten" : "Manage products") : (locale === "de" ? "Produktkatalog" : "Product catalog")}</h1>
            <p className="mt-1 text-sm text-muted">{total} {locale === "de" ? "Produkte" : "products"}</p>
          </div>
          {canManage ? <div className="flex flex-wrap gap-2">
            <Link href="/admin/products/promotions" className="rounded-xl border border-border/60 px-4 py-2.5 text-sm font-medium text-foreground transition hover:border-gold/40 hover:text-gold">{locale === "de" ? "Popup-Aktion" : "Promotion"}</Link>
            <Link href="/admin/products/new" className="rounded-xl bg-gold px-4 py-2.5 text-sm font-semibold text-black transition hover:bg-gold-deep">{locale === "de" ? "Neues Produkt" : "New product"}</Link>
          </div> : null}
        </header>

        {view === "catalog" ? <CatalogStockSummary summary={stockSummary} locale={locale} expanded={Boolean(q)}/> : null}
        {view === "catalog" ? (<AdminFilterForm key={filterQuery} className="glass-panel grid gap-3 rounded-2xl p-4 min-w-0 sm:grid-cols-2 xl:grid-cols-4 [&>input]:min-w-0 [&>select]:min-w-0 [&>select]:w-full" action="/admin/products">
          {layout === "list" ? <input type="hidden" name="layout" value="list" /> : null}
          <ScanSearchInput defaultValue={q} autoFocus={valueOf(params.scan) === "1"} autoOpen={valueOf(params.scan) === "1"} locale={locale === "de" ? "de" : "en"} placeholder={locale === "de" ? "Suchen oder Barcode scannen" : "Search or scan a barcode"} />
          <select name="brand" defaultValue={brand} className="rounded-xl border border-border/60 bg-surface/70 px-3 py-2.5 text-sm"><option value="">{locale === "de" ? "Alle Marken" : "All brands"}</option>{brandOptions.map((item) => (<option key={item.value} value={item.value}>{item.label} ({item.n})</option>))}</select>
          <select name="category" defaultValue={category} className="rounded-xl border border-border/60 bg-surface/70 px-3 py-2.5 text-sm"><option value="">{locale === "de" ? "Alle Kategorien" : "All categories"}</option><option value="smartphones">Smartphones</option><option value="tablets">Tablets</option><option value="parts">{locale === "de" ? "Ersatzteile" : "Spare parts"}</option><option value="accessories">Accessories</option><option value="laptops">Laptops</option><option value="consoles">Consoles</option></select>
          <select name="subcategory" defaultValue={subcategory} className="rounded-xl border border-border/60 bg-surface/70 px-3 py-2.5 text-sm"><option value="">{locale === "de" ? "Alle Unterkategorien" : "All subcategories"}</option>{subcategoryOptions.map((item) => (<option key={item.value} value={item.value}>{subcategoryLabel(item.value, locale)} ({item.n})</option>))}</select>
          <select name="condition" defaultValue={condition} className="rounded-xl border border-border/60 bg-surface/70 px-3 py-2.5 text-sm"><option value="">{locale === "de" ? "Alle Zustände" : "All conditions"}</option><option value="new">{locale === "de" ? "Neu" : "New"}</option><option value="open_box">Open-box</option><option value="used">{"A+"}</option></select>
          <select name="status" defaultValue={status} className="rounded-xl border border-border/60 bg-surface/70 px-3 py-2.5 text-sm"><option value="">{locale === "de" ? "Alle Status" : "All statuses"}</option><option value="active">{locale === "de" ? "Aktiv" : "Active"}</option><option value="inactive">{locale === "de" ? "Entwurf" : "Draft"}</option><option value="out-of-stock">{locale === "de" ? "Ausverkauft" : "Out of stock"}</option></select>
          <select name="sort" defaultValue={sort} className="rounded-xl border border-border/60 bg-surface/70 px-3 py-2.5 text-sm"><option value="newest">{locale === "de" ? "Zuletzt geändert" : "Recently updated"}</option><option value="oldest">{locale === "de" ? "Älteste" : "Oldest"}</option><option value="title">A–Z</option><option value="price-asc">{locale === "de" ? "Preis aufsteigend" : "Price low-high"}</option><option value="price-desc">{locale === "de" ? "Preis absteigend" : "Price high-low"}</option></select>
          <button className="rounded-xl bg-foreground px-4 py-2.5 text-sm font-semibold text-background">{locale === "de" ? "Anwenden" : "Apply"}</button>
        </AdminFilterForm>) : null}

        {view === "catalog" ? (() => {
          const toggle = (target: "grouped" | "list") => {
            const next = new URLSearchParams(filterQuery);
            next.delete("page");
            if (target === "list") next.set("layout", "list"); else next.delete("layout");
            const qs = next.toString();
            return `/admin/products${qs ? `?${qs}` : ""}`;
          };
          return (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="tablist" aria-label={locale === "de" ? "Ansicht" : "Layout"} className="inline-flex rounded-xl border border-border/60 p-1 text-sm">
                <Link role="tab" aria-selected={layout === "grouped"} href={toggle("grouped")} className={`rounded-lg px-3 py-1.5 font-medium transition ${layout === "grouped" ? "bg-gold text-black" : "text-muted hover:text-foreground"}`}>{locale === "de" ? "Nach Modell gruppiert" : "Grouped by model"}</Link>
                <Link role="tab" aria-selected={layout === "list"} href={toggle("list")} className={`rounded-lg px-3 py-1.5 font-medium transition ${layout === "list" ? "bg-gold text-black" : "text-muted hover:text-foreground"}`}>{locale === "de" ? "Liste" : "List"}</Link>
              </div>
              <SidebarSpaceToggle locale={locale} />
              {layout === "grouped" ? <p className="text-xs text-muted">{locale === "de" ? "Bestand mit − / + ändern, Preis eintippen und ✓ drücken. Maus auf ein Foto = große Vorschau." : "Change stock with − / +, type a price and press ✓. Hover a photo for a large preview."}</p> : null}
            </div>
          );
        })() : null}

        {view === "intake" || view === "history" ? <TelegramProductSubmissions locale={locale} rows={telegramRows} history={view === "history"} isOwner={isOwner}/> : null}
        {view === "approvals" ? (
          <PublishApprovalsPanel locale={locale} initialRequests={approvalRequests} initialDrafts={approvalDrafts} />
        ) : view === "intake" ? (
          <>
            <div className={`rounded-2xl border p-4 ${liveEnabled ? "border-red-500/30 bg-red-500/5" : "border-amber-500/25 bg-amber-500/5"}`}>
              <p className="font-semibold text-foreground">{liveEnabled ? dict.productIntakePage.pipelineLive : dict.productIntakePage.pipelineShadow}</p>
              <p className="mt-1 text-sm leading-6 text-muted">{liveEnabled ? dict.productIntakePage.liveDescription : dict.productIntakePage.shadowDescription}</p>
            </div>
            <ProductIntakeWizard locale={locale} products={wizardProducts.map((product) => ({ id: product.id, title: product.title, brand: product.brand, model: product.model, category: product.category, condition: product.condition, sku: product.sku, isActive: Boolean(product.is_active) }))} />
            {isOwner ? (
              <AdminProductIntakeQueue locale={locale} initialRuns={intakeRuns} initialDetail={detail} initialPreviewUrl={preview ? `/store/preview/${preview.token}` : null} />
            ) : (
              <p className="rounded-2xl border border-border/60 bg-surface/45 px-5 py-8 text-sm text-muted">{dict.productsWorkspace.wizardStaffHint}</p>
            )}
          </>
        ) : view === "history" ? (
          <ProductsHistoryPanel locale={locale} isOwner={isOwner} runs={intakeRuns} revisions={revisions} />
        ) : grouped ? (
          <section className="space-y-3">
            {grouped.groups.length === 0 ? (
              <div className="glass-panel rounded-2xl px-6 py-16 text-center"><h2 className="text-lg font-semibold">{locale === "de" ? "Keine Produkte gefunden" : "No products found"}</h2><p className="mt-2 text-sm text-muted">{locale === "de" ? "Ändere die Suche oder Filter." : "Adjust the search or filters."}</p></div>
            ) : (
              <GroupedProductCatalog
                locale={locale}
                groups={grouped.groups}
                canManage={canManage}
                discounts={campaignSelection.discounts}
                showBlackFriday={showBlackFriday}
                editHref={Object.fromEntries(grouped.groups.flatMap((group) => group.products.map((item) => [item.id, editorHref(item.id)])))}
              />
            )}
            <footer className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-sm text-muted"><span>{grouped.totalGroups} {locale === "de" ? "Modelle" : "models"} · {locale === "de" ? "Seite" : "Page"} {grouped.page} / {grouped.pages}</span><div className="flex gap-2"><Link aria-disabled={grouped.page <= 1} href={buildHref(Math.max(1, grouped.page - 1))} className={`rounded-lg border border-border/60 px-3 py-1.5 ${grouped.page <= 1 ? "pointer-events-none opacity-40" : "hover:border-gold/40 hover:text-gold"}`}>{locale === "de" ? "Zurück" : "Previous"}</Link><Link aria-disabled={grouped.page >= grouped.pages} href={buildHref(Math.min(grouped.pages, grouped.page + 1))} className={`rounded-lg border border-border/60 px-3 py-1.5 ${grouped.page >= grouped.pages ? "pointer-events-none opacity-40" : "hover:border-gold/40 hover:text-gold"}`}>{locale === "de" ? "Weiter" : "Next"}</Link></div></footer>
          </section>
        ) : (
        <section className={`${tableStyles.catalog} glass-panel overflow-hidden rounded-2xl`}>
          {products.length === 0 ? (
            <div className="px-6 py-16 text-center"><h2 className="text-lg font-semibold">{locale === "de" ? "Keine Produkte gefunden" : "No products found"}</h2><p className="mt-2 text-sm text-muted">{locale === "de" ? "Ändere die Suche oder Filter." : "Adjust the search or filters."}</p></div>
          ) : (
            <div className="overflow-x-auto">
              <table className={`${tableStyles.table} border-collapse text-left`}>
                <thead className="border-b border-border/60 bg-surface/50 text-xs text-muted"><tr><th className="px-4 py-3 font-medium">{locale === "de" ? "Produkt" : "Product"}</th><th className="px-4 py-3 font-medium">{locale === "de" ? "Kategorie" : "Category"}</th><th className="px-4 py-3 font-medium">{locale === "de" ? "Zustand" : "Condition"}</th><th className="px-4 py-3 font-medium">Status</th><th className="px-4 py-3 font-medium">{locale === "de" ? "Tipps" : "Tips"}</th><th className="px-4 py-3 font-medium">{dict.productsWorkspace.aiStatus}</th><th className="px-4 py-3 font-medium">{dict.productsWorkspace.latestCode}</th><th className="px-4 py-3 text-right font-medium">{locale === "de" ? "Preis" : "Price"}</th>{showBlackFriday ? <th className="px-4 py-3 font-medium text-red-300">Black Friday</th> : null}<th className="px-4 py-3 text-right font-medium">{locale === "de" ? "Lager" : "Stock"}</th><th className="px-4 py-3 font-medium">{locale === "de" ? "Geändert" : "Updated"}</th><th className="w-16" /></tr></thead>
                <tbody className="divide-y divide-border/50">
                  {products.map((product) => {
                    const justEdited = Boolean(product.is_active) && wasJustEdited(product.edited_minutes_ago);
                    const details = inventoryProductDetails(product, locale, 'product');
                    return (
                    <tr key={product.id} className={`group transition hover:bg-gold/[0.04] ${justEdited ? "bg-gold/[0.05]" : ""}`}>
                      <td className={`${tableStyles.titleCell} px-4 py-3`}><Link href={canManage ? editorHref(product.id) : buildHref(page)} prefetch={false} className="flex items-center gap-3"><HoverImagePreview src={product.images?.[0] ?? null} alt={product.title}><span className="relative block h-12 w-10 shrink-0 overflow-hidden rounded-lg border border-border/50 bg-white">{product.images?.[0] ? <Image src={product.images[0]} alt="" fill sizes="40px" className="object-contain" unoptimized={product.images[0].startsWith("/uploads/")} /> : null}</span></HoverImagePreview><span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><span className="break-words text-sm font-semibold text-foreground">{product.title}</span>{justEdited ? <span className="shrink-0 rounded-md bg-gold/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gold">{locale === "de" ? "Bearbeitet" : "Edited"}</span> : null}</span><span className="mt-0.5 block break-words text-xs text-muted">{[product.brand, product.model, product.sku].filter(Boolean).join(" · ")}</span>
                        <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                          <span><span className="text-muted">{dict.inventoryCatalog.color}: </span><span className="font-medium">{details.color || dict.inventoryCatalog.notSpecified}</span></span>
                          <span><span className="text-muted">{dict.inventoryCatalog.storage}: </span><span className="font-medium">{details.storage || dict.inventoryCatalog.notSpecified}</span></span>
                        </span>
                      </span></Link></td>
                      <td data-label={locale === "de" ? "Kategorie" : "Category"} className="px-4 py-3 text-sm text-muted">{product.category}{product.subcategory && product.subcategory !== product.category ? <span className="mt-0.5 block text-xs text-muted/70">{subcategoryLabel(product.subcategory, locale)}</span> : null}</td><td data-label={locale === "de" ? "Zustand" : "Condition"} className="px-4 py-3 text-sm text-muted">{product.condition === "open_box" ? "Open-box" : product.condition === "used" ? "A+" : (locale === "de" ? "Neu" : "New")}</td>
                      <td data-label="Status" className="px-4 py-3">{canManage ? <ProductDeactivateButton id={product.id} title={product.title} isActive={Boolean(product.is_active)} locale={locale} /> : <span className="text-sm text-muted">{product.is_active ? (locale === "de" ? "Aktiv" : "Active") : (locale === "de" ? "Entwurf" : "Draft")}</span>}</td>
                      <td data-label={locale === "de" ? "Tipps" : "Tips"} className="px-4 py-3"><ProductTipsBadge tips={tipsByProduct.get(product.id)!} locale={locale} /></td>
                      <td data-label={dict.productsWorkspace.aiStatus} className="px-4 py-3 text-sm text-muted">{statusLabel(summaries.get(product.id)?.status ?? "none")}<span className="mt-0.5 block text-xs">{summaries.get(product.id)?.intakeCode ?? "—"}</span></td>
                      <td data-label={dict.productsWorkspace.latestCode} className="px-4 py-3">{canManage ? <Link href={editorHref(product.id, "#ai-intake")} prefetch={false} className="text-sm font-semibold text-gold">{dict.productsWorkspace.aiUpdate}</Link> : <span className="text-sm text-muted">—</span>}</td>
                      <td data-label={locale === "de" ? "Preis" : "Price"} className="px-4 py-3 text-right text-sm font-semibold tabular-nums">{money(locale, product.price)}</td>{showBlackFriday ? <td data-label="Black Friday" className="px-4 py-3">{canManage ? <BlackFridayDiscountEditor variant="cell" locale={locale} productId={product.id} price={Number(product.price)} brand={product.brand} category={product.category} initial={campaignSelection.discounts[product.id] ?? null} /> : <span className="text-sm text-muted">—</span>}</td> : null}<td data-label={locale === "de" ? "Lager" : "Stock"} className={`px-4 py-3 text-right text-sm tabular-nums ${(product.stock ?? 0) <= 0 ? "font-medium text-red-500" : "text-muted"}`}>{product.stock ?? 0}</td>
                      <td data-label={locale === "de" ? "Geändert" : "Updated"} className={`${tableStyles.updatedCell} px-4 py-3 text-sm text-muted`}>
                        {product.updated_at ? <div className="space-y-1.5">
                          <time dateTime={new Date(product.updated_at).toISOString()} className="block whitespace-nowrap text-xs tabular-nums">{editedAt(locale, product.updated_at)}</time>
                          {justEdited ? <span className="inline-flex flex-wrap items-center gap-1.5 rounded-md bg-gold/15 px-2 py-1 text-xs font-medium text-gold">{locale === "de" ? "Bearbeitet" : "Edited"}<span className="font-normal opacity-70">{sinceEdit(locale, product.edited_minutes_ago ?? 0)}</span></span> : null}
                        </div> : "—"}
                      </td>
                      <td className={`${tableStyles.editCell} px-4 py-3`}>{canManage ? <><Link href={editorHref(product.id)} prefetch={false} aria-label={locale === "de" ? `${product.title} bearbeiten` : `Edit ${product.title}`} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition group-hover:bg-gold/10 group-hover:text-gold">→</Link><a href={`/admin/products/${product.id}/label`} target="_blank" rel="noopener" title={locale === "de" ? "Etikett drucken" : "Print label"} aria-label={locale === "de" ? `Etikett drucken: ${product.title}` : `Print label: ${product.title}`} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition hover:bg-gold/10 hover:text-gold">🖨</a><ProductDeleteButton id={product.id} title={product.title} locale={locale}/></> : null}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 px-4 py-3 text-sm text-muted"><span>{locale === "de" ? "Seite" : "Page"} {page} / {pages}</span><div className="flex gap-2"><Link aria-disabled={page <= 1} href={buildHref(Math.max(1, page - 1))} className={`rounded-lg border border-border/60 px-3 py-1.5 ${page <= 1 ? "pointer-events-none opacity-40" : "hover:border-gold/40 hover:text-gold"}`}>{locale === "de" ? "Zurück" : "Previous"}</Link><Link aria-disabled={page >= pages} href={buildHref(Math.min(pages, page + 1))} className={`rounded-lg border border-border/60 px-3 py-1.5 ${page >= pages ? "pointer-events-none opacity-40" : "hover:border-gold/40 hover:text-gold"}`}>{locale === "de" ? "Weiter" : "Next"}</Link></div></footer>
        </section>
        )}
      </div>
      </ProductsWorkspaceTabs>
    </AdminShell>
  );
}
