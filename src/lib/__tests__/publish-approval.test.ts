import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockClientQuery = vi.fn();
const mockReviewProduct = vi.fn();
const mockAutoPublish = vi.fn(async () => []);

vi.mock('@/lib/db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: async (fn: (client: { query: typeof mockClientQuery }) => Promise<unknown>) =>
    fn({ query: mockClientQuery }),
}));

vi.mock('@/lib/publish-ai-review', async () => {
  const actual = await vi.importActual<typeof import('@/lib/publish-ai-review')>('@/lib/publish-ai-review');
  return {
    ...actual,
    reviewProductForPublication: (...args: unknown[]) => mockReviewProduct(...args),
  };
});

vi.mock('@/lib/marketing', () => ({
  autoPublishProductPromotion: () => mockAutoPublish(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import {
  buildApproverKeyboard,
  decidePublishApproval,
  formatApproverApprovalCard,
  formatDecisionBroadcast,
  formatStaffWaitingNotice,
  getApproverChatIds,
  getStaffViewerChatIds,
  isPublishApprover,
  submitProductsForPublishApproval,
} from '@/lib/telegram-products/publish-approval';

describe('publish approval workflow (roster, payloads, atomic transitions)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it('enforces confirmed team roster and excludes unreachable 5937415672', () => {
    expect(getApproverChatIds()).toEqual(['6244202134', '133248780']);
    expect(getStaffViewerChatIds()).toEqual(['8638723265']);
    expect(isPublishApprover('6244202134')).toBe(true); // Safi Zadah
    expect(isPublishApprover('133248780')).toBe(true); // Jamshid
    expect(isPublishApprover('8638723265')).toBe(false); // Mansoor
    expect(isPublishApprover('5937415672')).toBe(false); // Excluded

    vi.stubEnv('TELEGRAM_APPROVER_CHAT_IDS', '6244202134,5937415672,133248780');
    expect(getApproverChatIds()).toEqual(['6244202134', '133248780']);
  });

  it('formats distinct Telegram payloads for Safi/Jamshid (with buttons) vs Mansoor (short list, no buttons)', () => {
    const items = [
      {
        productId: '11111111-1111-4111-8111-111111111111',
        title: 'Apple iPhone 17 Pro',
        color: 'Cosmic Orange',
        storage: '256 GB',
        qty: 1,
        priceCents: 101900,
        condition: 'new',
        aiIssues: [
          {
            severity: 'critical' as const,
            field: 'price',
            code: 'sibling_color_price_anomaly',
            messageDe: 'Preis-Ausreißer: 1019 € statt 1249 €',
          },
        ],
        aiAutoFilled: ['description'],
      },
    ];

    const approverText = formatApproverApprovalCard({
      requestNumber: 7,
      submittedByEmail: 'info@apfel-park.de',
      aiVerdict: 'critical',
      items,
    });
    expect(approverText).toContain('#7');
    expect(approverText).toContain('Apple iPhone 17 Pro · Cosmic Orange · 256 GB · 1× · 1019 €');
    expect(approverText).toContain('🚨 AI-Warnungen');
    expect(approverText).toContain('Preis-Ausreißer');
    expect(approverText).toContain('description');

    const kb = buildApproverKeyboard('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const callbacks = kb.inline_keyboard.flat().map((b) => b.callback_data);
    expect(callbacks).toEqual([
      'apv:approve:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'apv:revise:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'apv:deny:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ]);

    const staffText = formatStaffWaitingNotice({
      requestNumber: 7,
      aiVerdict: 'critical',
      items,
    });
    expect(staffText).toContain('⏳ Wartet auf Freigabe von Safi (#7)');
    expect(staffText).toContain('Apple iPhone 17 Pro · Cosmic Orange · 1× · 1019 €');
    expect(staffText).toContain('⚠️ AI-Hinweis');

    const broadcast = formatDecisionBroadcast({
      requestNumber: 7,
      status: 'approved',
      decidedByName: 'Safi Zadah',
      items,
    });
    expect(broadcast).toContain('✅ Veröffentlicht (freigegeben von Safi Zadah) · #7');
  });

  it('forces draft is_active=false on submit and routes cards to approvers + short list to Mansoor', async () => {
    const pid = '11111111-1111-4111-8111-111111111111';
    const reqId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    mockQuery.mockResolvedValue({ rows: [] });
    mockReviewProduct.mockResolvedValue({
      product: {
        id: pid,
        title: 'Apple iPhone 17 Pro',
        condition: 'new',
        price: 1249,
        stock: 2,
        variants: [{ color: 'Silber', storage: '256 GB', price: 1249, stock: 2 }],
      },
      review: {
        verdict: 'ok',
        issues: [],
        aiAutoFilledFields: [],
        geminiUsed: true,
      },
    });
    mockClientQuery
      .mockResolvedValueOnce({ rows: [{ id: reqId, request_number: 12 }] })
      .mockResolvedValueOnce({ rows: [] });

    const sent: Array<{ chatId: string; text: string; hasButtons: boolean }> = [];
    const sendMessage = vi.fn(async (chatId: string, text: string, markup?: unknown) => {
      sent.push({ chatId, text, hasButtons: Boolean(markup) });
      return 100 + sent.length;
    });

    const result = await submitProductsForPublishApproval(
      {
        productIds: [pid],
        submittedByEmail: 'info@apfel-park.de',
        source: 'smartphone_editor',
      },
      { sendMessage },
    );

    expect(result.status).toBe('pending_approval');
    expect(result.requestNumber).toBe(12);
    // Forced inactive in DB
    expect(mockQuery.mock.calls[0][0]).toContain('SET is_active = false');
    // Safi & Jamshid get buttons; Mansoor gets NO buttons; 5937415672 gets nothing
    expect(sent.find((s) => s.chatId === '6244202134')?.hasButtons).toBe(true);
    expect(sent.find((s) => s.chatId === '133248780')?.hasButtons).toBe(true);
    expect(sent.find((s) => s.chatId === '8638723265')?.hasButtons).toBe(false);
    expect(sent.find((s) => s.chatId === '5937415672')).toBeUndefined();
  });

  it('rejects non-approver (Mansoor 8638723265) with 403 forbidden', async () => {
    await expect(
      decidePublishApproval({
        requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        action: 'approve',
        telegramUserId: '8638723265',
      }),
    ).rejects.toMatchObject({ status: 403, message: 'forbidden' });
  });

  it('atomically activates products on approver approve, edits approver cards, and is idempotent on second click', async () => {
    const reqId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const pid = '11111111-1111-4111-8111-111111111111';
    const itemRow = {
      id: '22222222-2222-4222-8222-222222222222',
      product_id: pid,
      title: 'Apple iPhone 17 Pro',
      color: 'Silber',
      storage: '256 GB',
      qty: 2,
      price_cents: 124900,
      condition: 'new',
      ai_issues: [],
      ai_auto_filled: [],
    };

    // First click by Safi (6244202134)
    mockClientQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: reqId,
            request_number: 12,
            status: 'pending_approval',
            ai_verdict: 'ok',
            telegram_message_refs: { '6244202134': 501, '133248780': 502 },
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [itemRow] })
      .mockResolvedValueOnce({ rows: [] }) // UPDATE request
      .mockResolvedValueOnce({
        rows: [
          {
            id: pid,
            title: 'Apple iPhone 17 Pro',
            slug: 'iphone-17-pro',
            images: ['/uploads/a.webp'],
            price: 1249,
          },
        ],
      }) // UPDATE products SET is_active = true
      .mockResolvedValueOnce({ rows: [] }); // UPDATE inventory_skus

    const sendMessage = vi.fn(async () => 999);
    const editMessage = vi.fn(async () => true);

    const first = await decidePublishApproval(
      {
        requestId: reqId,
        action: 'approve',
        telegramUserId: '6244202134',
      },
      { sendMessage, editMessage },
    );

    expect(first.alreadyDecided).toBe(false);
    expect(first.status).toBe('approved');
    expect(first.decidedByName).toBe('Safi Zadah');
    // Both approvers' cards edited to remove buttons
    expect(editMessage).toHaveBeenCalledTimes(2);
    // Broadcast sent to Mansoor, Safi, Jamshid
    expect(sendMessage).toHaveBeenCalledTimes(3);
    // Product activated
    const activateSql = String(mockClientQuery.mock.calls[3][0]);
    expect(activateSql).toContain('SET is_active = true');

    // Second click by Jamshid (133248780) -> idempotent no-op!
    vi.clearAllMocks();
    mockClientQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: reqId,
            request_number: 12,
            status: 'approved',
            decided_by_name: 'Safi Zadah',
            ai_verdict: 'ok',
            telegram_message_refs: {},
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [itemRow] });

    const second = await decidePublishApproval(
      {
        requestId: reqId,
        action: 'approve',
        telegramUserId: '133248780',
      },
      { sendMessage, editMessage },
    );

    expect(second.alreadyDecided).toBe(true);
    expect(second.status).toBe('approved');
    expect(editMessage).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('keeps products inactive (is_active=false) on revise or deny', async () => {
    const reqId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const pid = '11111111-1111-4111-8111-111111111111';

    mockClientQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: reqId,
            request_number: 13,
            status: 'pending_approval',
            ai_verdict: 'critical',
            telegram_message_refs: { '6244202134': 601 },
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            product_id: pid,
            title: 'Apple iPhone 17 Pro',
            color: 'Cosmic Orange',
            storage: '256 GB',
            qty: 1,
            price_cents: 101900,
            condition: 'new',
            ai_issues: [],
            ai_auto_filled: [],
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const sendMessage = vi.fn(async () => 888);
    const editMessage = vi.fn(async () => true);

    const res = await decidePublishApproval(
      {
        requestId: reqId,
        action: 'revise',
        telegramUserId: '133248780',
        note: 'Preis bitte von 1019 € auf 1249 € korrigieren',
      },
      { sendMessage, editMessage },
    );

    expect(res.status).toBe('revision_requested');
    expect(res.decidedByName).toBe('Jamshid');
    // Must NEVER run UPDATE products SET is_active = true
    const allSql = mockClientQuery.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allSql).not.toContain('SET is_active = true');
    expect(editMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(3);
  });
});
