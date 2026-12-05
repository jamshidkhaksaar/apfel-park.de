import { expect, it, vi } from 'vitest';

import { GET } from '@/app/chatgpt-products.csv/route';
import { getProducts, type Product } from '@/lib/products';

vi.mock('@/lib/products', () => ({ getProducts: vi.fn() }));

it('serves a fresh German CSV snapshot and returns 503 when the catalog fails', async () => {
  const product = {
    id: 'phone',
    slug: 'phone',
    title: 'Phone "Special"',
    subtitle: '',
    description: 'Telefon, schwarz',
    brand: 'Example',
    price: 200,
    image: '/phone.jpg',
    images: [],
    stock: 1,
    category: 'smartphones',
    condition: 'new',
    isOpenBox: false,
    hasRealProductPhotos: true,
    identifierStatus: 'unknown',
    featureBullets: [],
    specs: [],
    faq: [],
    variants: [],
    hasDiscount: false,
  } satisfies Product;
  const getCatalog = vi.mocked(getProducts);
  getCatalog
    .mockResolvedValueOnce([product])
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('Catalog unavailable'));

  const response = await GET();
  expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  const body = await response.text();
  expect(body).toContain('"phone","Phone ""Special""","Telefon, schwarz"');
  expect(body).toContain('"in_stock","200.00 EUR","new","[""DE""]","DE"');
  expect(await (await GET()).text()).not.toContain('Phone');
  expect((await GET()).status).toBe(503);
});
