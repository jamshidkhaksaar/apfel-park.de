import { describe, expect, it } from 'vitest';

import { buildInvoiceSnapshot, type InvoiceOrder, type InvoiceSettings } from '@/lib/order-invoice';
import { renderOrderInvoicePdf } from '@/lib/order-invoice-pdf';
import { buildCustomerInvoiceEmail } from '@/lib/order-invoice-template';

const approvedSettings: InvoiceSettings = {
  approvedAt: '2026-09-27T15:30:42.180Z',
  taxId: 'DE345074336',
  taxConfirmed: true,
};

const makePickupOrder = (overrides: Partial<InvoiceOrder> = {}): InvoiceOrder => ({
  id: 'ad6ab118-6ec2-4eb1-9cfb-021f91f7b2d7',
  order_number: 83,
  payment_status: 'paid',
  status: 'paid',
  customer_name: 'Angela Werner',
  customer_email: 'david@sunctllc.com',
  customer_address: null,
  shipping_method: 'pickup',
  paid_at: '2026-12-04T20:50:31.264Z',
  provider: 'stripe',
  checkout_locale: 'en',
  currency: 'EUR',
  subtotal_amount: '149.00',
  shipping_amount: '0.00',
  discount_amount: '0.00',
  total_amount: '149.00',
  vat_rate: '0.1900',
  vat_amount: '23.79',
  items: [
    {
      title: 'OnePlus 7T 128 GB - Glacier Blue 128 GB',
      variantColor: 'Glacier Blue',
      variantStorage: '128 GB',
      sku: 'AP-f8e43a82-c934-417f-9a79-dfe3cbd3c112',
      quantity: 1,
      unitAmount: 149,
      lineAmount: 149,
      condition: 'used',
    },
  ],
  ...overrides,
});

describe('customer order invoice generation (§ 33 UStDV pickup support & locale override)', () => {
  it('allows Kleinbetragsrechnung (<= 250 EUR) without street address, omits orphan DE country, and renders valid PDF', async () => {
    const snapshot = buildInvoiceSnapshot(makePickupOrder(), approvedSettings, {
      number: 'AP-2026-000013',
      supplyDate: '',
      taxMode: 'standard',
      locale: 'de',
    });

    expect(snapshot.orderLabel).toBe('A-83');
    expect(snapshot.locale).toBe('de');
    expect(snapshot.customer.name).toBe('Angela Werner');
    expect(snapshot.customer.line1).toBe('');
    expect(snapshot.customer.country).toBe('');
    expect(snapshot.totalCents).toBe(14900);
    expect(snapshot.vatCents).toBe(2379);

    const pdf = await renderOrderInvoicePdf(snapshot);
    expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(2000);

    const email = buildCustomerInvoiceEmail(
      snapshot,
      'Wir senden dir diese Rechnung an deine alternative E-Mail-Adresse.',
    );
    expect(email.subject).toContain('AP-2026-000013');
    expect(email.html).toContain('Hallo Angela Werner');
    expect(email.html).toContain('alternative E-Mail-Adresse');
    expect(email.text).toContain('alternative E-Mail-Adresse');
  });

  it('still requires complete street address for orders above 250 EUR (§ 14 Abs. 4 UStG)', () => {
    const highOrder = makePickupOrder({
      subtotal_amount: '299.00',
      total_amount: '299.00',
      vat_amount: '47.74',
      items: [
        {
          title: 'Apple iPhone 13 128 GB',
          quantity: 1,
          unitAmount: 299,
          lineAmount: 299,
          condition: 'used',
        },
      ],
    });

    expect(() =>
      buildInvoiceSnapshot(highOrder, approvedSettings, {
        number: 'AP-2026-000014',
        supplyDate: '',
        taxMode: 'standard',
      }),
    ).toThrow('Complete billing name and address are required');
  });

  it('rejects partial street address even when <= 250 EUR', () => {
    expect(() =>
      buildInvoiceSnapshot(makePickupOrder(), approvedSettings, {
        number: 'AP-2026-000015',
        supplyDate: '',
        taxMode: 'standard',
        billingAddress: { name: 'Angela Werner', line1: 'Musterstr. 1', postalCode: '', city: '', country: 'DE' },
      }),
    ).toThrow('Complete billing name and address are required');
  });
});
