import { NextRequest, NextResponse } from 'next/server';
import {
  authorizeTelegramTransport,
  readBoundedBody,
  telegramError,
} from '@/lib/telegram-products/http';
import {
  attachPublishDecisionNote,
  decidePublishApproval,
  formatPendingSummaryText,
  listPublishApprovals,
  PublishApprovalError,
  type PublishApprovalAction,
} from '@/lib/telegram-products/publish-approval';

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const raw = await readBoundedBody(request);
    authorizeTelegramTransport(request, raw);
    const body = JSON.parse(raw) as {
      action?: string;
      telegramId?: string;
      name?: string;
      requestId?: string;
      decision?: string;
      note?: string;
    };

    const telegramId = String(body.telegramId ?? '').trim();

    if (body.action === 'pending') {
      const pending = await listPublishApprovals({ status: 'pending_approval', limit: 15 });
      return NextResponse.json(
        {
          ok: true,
          count: pending.length,
          text: formatPendingSummaryText(pending),
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    if (body.action === 'decide') {
      const decision = String(body.decision ?? '') as PublishApprovalAction;
      const result = await decidePublishApproval({
        requestId: String(body.requestId ?? ''),
        action: decision,
        telegramUserId: telegramId,
        telegramUserName: typeof body.name === 'string' ? body.name : null,
        note: typeof body.note === 'string' ? body.note : null,
      });

      const feedbackText = result.alreadyDecided
        ? `ℹ️ Anfrage #${result.requestNumber} wurde bereits entschieden (${result.status} von ${result.decidedByName}).`
        : result.status === 'approved'
          ? `✅ Anfrage #${result.requestNumber} freigegeben & veröffentlicht!`
          : result.status === 'revision_requested'
            ? `✏️ Überarbeitung für #${result.requestNumber} angefordert. Optional: sende jetzt einen kurzen Kommentar als Nachricht.`
            : `❌ Anfrage #${result.requestNumber} abgelehnt. Optional: sende jetzt einen kurzen Grund als Nachricht.`;

      return NextResponse.json(
        {
          ...result,
          text: feedbackText,
          promptForNote: !result.alreadyDecided && result.status !== 'approved',
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    if (body.action === 'note') {
      const result = await attachPublishDecisionNote({
        requestId: String(body.requestId ?? ''),
        telegramUserId: telegramId,
        note: String(body.note ?? ''),
      });
      return NextResponse.json(
        {
          ...result,
          text: `💬 Kommentar zu #${result.requestNumber} gespeichert und an das Team gesendet.`,
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    throw new PublishApprovalError('invalid_action', 400);
  } catch (error) {
    if (error instanceof PublishApprovalError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    return telegramError(error);
  }
}
