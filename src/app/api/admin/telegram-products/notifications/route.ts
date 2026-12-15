import { NextRequest, NextResponse } from 'next/server';
import { canManageProducts } from '@/lib/admin-auth';
import { query } from '@/lib/db';
import { isProductIntakeOwner } from '@/lib/product-intake/owner';
import { readSessionUserFromRequest } from '@/lib/session';
import { telegramError } from '@/lib/telegram-products/http';
import { telegramProductsEnabled } from '@/lib/telegram-products/repository';

// Polled by the admin toast:
// 1. Telegram product drafts entering owner review (owner only)
// 2. Publish approval requests created or decided after `since` (all product managers)
export const GET = async (request: NextRequest): Promise<NextResponse> => {
  try {
    const user = await readSessionUserFromRequest(request);
    if (!canManageProducts(user)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    const sinceParam = request.nextUrl.searchParams.get('since') ?? '';
    const since =
      sinceParam && !Number.isNaN(Date.parse(sinceParam)) ? sinceParam : null;

    let items: Array<{
      id: string;
      title: string;
      displayName: string;
      submittedAt: string;
    }> = [];

    if (isProductIntakeOwner(user) && telegramProductsEnabled()) {
      const rows = (
        await query(
          `SELECT s.id::text AS id, s.submitted_at, m.display_name,
                  d.document->'shared'->>'title' AS title,
                  d.document->'shared'->>'brand' AS brand,
                  d.document->'shared'->>'model' AS model
             FROM telegram_product_sessions s
             JOIN telegram_product_members m ON m.id = s.member_id
             JOIN smartphone_editor_drafts d ON d.id = s.draft_id
            WHERE s.status = 'submitted'
              AND d.deleted_at IS NULL
              AND ($1::timestamptz IS NULL OR s.submitted_at > $1::timestamptz)
            ORDER BY s.submitted_at DESC
            LIMIT 10`,
          [since],
        )
      ).rows;
      items = rows.map((row) => ({
        id: String(row.id),
        title: String(row.title ?? [row.brand, row.model].filter(Boolean).join(' ')),
        displayName: String(row.display_name ?? ''),
        submittedAt: new Date(String(row.submitted_at)).toISOString(),
      }));
    }

    const approvalRows = (
      await query(
        `SELECT r.id::text AS id,
                r.request_number,
                r.status,
                r.ai_verdict,
                r.decided_by_name,
                r.decision_note,
                r.updated_at,
                (SELECT count(*)::int FROM product_publish_request_items i WHERE i.request_id = r.id) AS item_count,
                (SELECT i.title FROM product_publish_request_items i WHERE i.request_id = r.id ORDER BY i.created_at ASC LIMIT 1) AS first_title
           FROM product_publish_requests r
          WHERE ($1::timestamptz IS NULL OR r.updated_at > $1::timestamptz)
          ORDER BY r.updated_at DESC
          LIMIT 10`,
        [since],
      )
    ).rows;

    const approvals = approvalRows.map((row) => ({
      id: String(row.id),
      requestNumber: Number(row.request_number),
      status: String(row.status),
      aiVerdict: String(row.ai_verdict ?? 'ok'),
      decidedByName: typeof row.decided_by_name === 'string' ? row.decided_by_name : null,
      decisionNote: typeof row.decision_note === 'string' ? row.decision_note : null,
      itemCount: Number(row.item_count ?? 0),
      firstTitle: typeof row.first_title === 'string' ? row.first_title : '',
      updatedAt: new Date(String(row.updated_at)).toISOString(),
    }));

    return NextResponse.json(
      { items, approvals },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    return telegramError(error);
  }
};
