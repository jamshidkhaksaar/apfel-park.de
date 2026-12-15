import { NextRequest, NextResponse } from 'next/server';
import { canManageProducts } from '@/lib/admin-auth';
import { rejectCrossSiteAdminMutation } from '@/lib/admin-csrf';
import { readSessionUserFromRequest } from '@/lib/session';
import {
  listDraftProductsForBatchApproval,
  listPublishApprovals,
  PublishApprovalError,
  submitProductsForPublishApproval,
} from '@/lib/telegram-products/publish-approval';

export async function GET(request: NextRequest) {
  const user = await readSessionUserFromRequest(request);
  if (!canManageProducts(user)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const [requests, drafts] = await Promise.all([
      listPublishApprovals({ limit: 40 }),
      listDraftProductsForBatchApproval(60),
    ]);
    return NextResponse.json(
      {
        requests,
        drafts,
        pendingCount: requests.filter((r) => r.status === 'pending_approval').length,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('[publish-approvals GET]', error);
    return NextResponse.json({ error: 'Failed to load approvals' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const user = await readSessionUserFromRequest(request);
  if (!canManageProducts(user)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const csrf = rejectCrossSiteAdminMutation(request);
  if (csrf) return csrf;

  try {
    const body = (await request.json().catch(() => ({}))) as {
      productIds?: unknown;
      allDrafts?: unknown;
    };

    let productIds: string[] = Array.isArray(body.productIds)
      ? body.productIds.filter((id): id is string => typeof id === 'string')
      : [];

    if (body.allDrafts === true && productIds.length === 0) {
      const drafts = await listDraftProductsForBatchApproval(50);
      productIds = drafts.filter((d) => !d.alreadyPending).map((d) => d.id);
    }

    if (productIds.length === 0) {
      return NextResponse.json(
        { error: 'Keine Entwürfe ausgewählt.' },
        { status: 400 },
      );
    }
    if (productIds.length > 50) {
      return NextResponse.json(
        { error: 'Maximal 50 Produkte pro Freigabeanfrage.' },
        { status: 400 },
      );
    }

    const result = await submitProductsForPublishApproval({
      productIds,
      submittedByEmail: user?.email ?? null,
      submittedByName: user?.email ?? null,
      source: 'admin_batch',
    });

    return NextResponse.json(
      {
        success: true,
        status: result.status,
        requestId: result.requestId,
        requestNumber: result.requestNumber,
        aiVerdict: result.aiVerdict,
        items: result.items,
      },
      { status: 202, headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (error instanceof PublishApprovalError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[publish-approvals POST]', error);
    return NextResponse.json({ error: 'Freigabeanfrage fehlgeschlagen.' }, { status: 500 });
  }
}
