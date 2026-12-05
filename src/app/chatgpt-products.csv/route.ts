import { descriptionFor, googleMerchantItemId, googleMerchantTitle, variantTokenFor } from '@/lib/google-merchant';
import { getProducts, type ProductVariant } from '@/lib/products';
import { siteInfo } from '@/lib/site';

export const dynamic = 'force-dynamic';

const columns = [
  'item_id', 'title', 'description', 'url', 'brand', 'seller_name',
  'image_url', 'availability', 'price', 'condition', 'target_countries', 'store_country',
  'group_id', 'listing_has_variations', 'variant_dict',
];

const csvRow = (cells: string[]): string =>
  cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(',');

export const GET = async (): Promise<Response> => {
  try {
    const products = await getProducts(undefined, undefined, 'de', { failOnError: true });
    const rows = products.flatMap((product) => {
      const brand = product.brand?.trim();
      if (!brand) return [];

      const variants: (ProductVariant | undefined)[] = product.variants.length ? product.variants : [undefined];
      return variants.flatMap((variant, index) => {
        const price = variant?.price ?? product.price;
        const image = variant?.images?.find(Boolean) ||
          product.images[variant?.imageIndex ?? -1] || product.image;
        if (!image || !Number.isFinite(price) || price <= 0) return [];

        const url = new URL(`/de/store/${encodeURIComponent(product.slug)}`, siteInfo.url);
        const variantToken = variantTokenFor(variant, index);
        if (variantToken) url.searchParams.set('variant', variantToken);
        const imageUrl = new URL(image, siteInfo.url);
        if (imageUrl.protocol !== 'https:' && imageUrl.protocol !== 'http:') return [];

        const options = Object.fromEntries(
          Object.entries({ color: variant?.color, storage: variant?.storage })
            .filter(([, value]) => value?.trim()),
        );
        const grouped = Boolean(variant && Object.keys(options).length);

        return [csvRow([
          googleMerchantItemId(product.id, variant, index),
          googleMerchantTitle(product, variant),
          descriptionFor(product),
          url.href,
          brand,
          siteInfo.name,
          imageUrl.href,
          (variant?.stock ?? product.stock ?? 0) > 0 ? 'in_stock' : 'out_of_stock',
          `${price.toFixed(2)} EUR`,
          product.condition === 'new' ? 'new' : 'used',
          '["DE"]',
          'DE',
          grouped ? product.id : '',
          grouped ? 'true' : '',
          grouped ? JSON.stringify(options) : '',
        ])];
      });
    });

    return new Response([columns.join(','), ...rows, ''].join('\r\n'), {
      headers: {
        'Cache-Control': 'public, max-age=60, s-maxage=60',
        'Content-Type': 'text/csv; charset=utf-8',
      },
    });
  } catch (error) {
    console.error('[chatgpt-products-feed] generation failed', error);
    return new Response('Product feed temporarily unavailable. Please retry later.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'Retry-After': '300' },
    });
  }
};
