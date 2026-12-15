import { readFile } from 'node:fs/promises';
import { revalidatePath } from 'next/cache';
import { query, withTransaction } from '@/lib/db';
import { autoPublishProductPromotion } from '@/lib/marketing';
import {
  resolveProductColor,
  resolveProductStorage,
  reviewProductForPublication,
  type ReviewIssue,
  type ReviewVerdict,
} from '@/lib/publish-ai-review';

export type PublishApprovalStatus =
  | 'pending_approval'
  | 'approved'
  | 'revision_requested'
  | 'denied';

export type PublishApprovalAction = 'approve' | 'revise' | 'deny';

export type PublishApprovalSource =
  | 'smartphone_editor'
  | 'admin_product'
  | 'admin_batch'
  | 'telegram_bot';

export type PublishApprovalItem = {
  id?: string;
  productId: string;
  title: string;
  color: string | null;
  storage: string | null;
  qty: number;
  priceCents: number;
  condition: string;
  aiIssues: ReviewIssue[];
  aiAutoFilled: string[];
};

export type PublishApprovalRequestRecord = {
  id: string;
  requestNumber: number;
  status: PublishApprovalStatus;
  submittedByEmail: string | null;
  submittedByName: string | null;
  source: PublishApprovalSource;
  draftId: string | null;
  aiVerdict: ReviewVerdict;
  aiSummary: Record<string, unknown>;
  decisionNote: string | null;
  decidedByTelegramId: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  telegramMessageRefs: Record<string, number>;
  createdAt: string;
  updatedAt: string;
  items: PublishApprovalItem[];
};

export class PublishApprovalError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export const DEFAULT_APPROVER_CHAT_IDS = ['6244202134', '133248780'] as const;
export const DEFAULT_STAFF_NOTIFY_CHAT_IDS = ['8638723265'] as const;
export const EXCLUDED_TELEGRAM_CHAT_IDS = new Set(['5937415672']);

const KNOWN_MEMBER_NAMES: Record<string, string> = {
  '6244202134': 'Safi Zadah',
  '133248780': 'Jamshid',
  '8638723265': 'Mansoor Khan Safi Qahiri',
};

const VALID_CHAT_ID = /^[1-9]\d{0,15}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseChatIds(raw: string | undefined, defaults: readonly string[]): string[] {
  const source = raw && raw.trim() ? raw.split(',') : [...defaults];
  return [
    ...new Set(
      source
        .map((id) => id.trim())
        .filter((id) => VALID_CHAT_ID.test(id) && !EXCLUDED_TELEGRAM_CHAT_IDS.has(id)),
    ),
  ];
}

export function getApproverChatIds(): string[] {
  return parseChatIds(process.env.TELEGRAM_APPROVER_CHAT_IDS, DEFAULT_APPROVER_CHAT_IDS);
}

export function getStaffViewerChatIds(): string[] {
  const approvers = new Set(getApproverChatIds());
  return parseChatIds(
    process.env.TELEGRAM_STAFF_NOTIFY_CHAT_IDS,
    DEFAULT_STAFF_NOTIFY_CHAT_IDS,
  ).filter((id) => !approvers.has(id));
}

export function isPublishApprover(telegramUserId: string | number | null | undefined): boolean {
  const normalized = String(telegramUserId ?? '').trim();
  if (!VALID_CHAT_ID.test(normalized)) return false;
  return getApproverChatIds().includes(normalized);
}

export function approverDisplayName(
  telegramUserId: string | number | null | undefined,
  fallback?: string | null,
): string {
  const normalized = String(telegramUserId ?? '').trim();
  if (KNOWN_MEMBER_NAMES[normalized]) return KNOWN_MEMBER_NAMES[normalized];
  if (fallback && fallback.trim()) return fallback.trim();
  return normalized ? `Telegram ${normalized}` : 'Admin';
}

const resolveBotToken = async (): Promise<string | null> => {
  let token = process.env.TELEGRAM_PRODUCT_BOT_TOKEN?.trim();
  if (!token) {
    try {
      const config = await readFile(
        '/srv/bot-factory/bots/apfel-park-intake-v2/.env',
        'utf8',
      );
      token = config
        .match(/^BOT_TOKEN=(.*)$/m)?.[1]
        ?.trim()
        .replace(/^(['"])(.*)\1$/, '$2');
    } catch {
      return null;
    }
  }
  return token && /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token) ? token : null;
};

type TelegramInlineMarkup = {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
};

export type TelegramTransportDeps = {
  sendMessage?: (
    chatId: string,
    text: string,
    replyMarkup?: TelegramInlineMarkup,
  ) => Promise<number | null>;
  editMessage?: (chatId: string, messageId: number, text: string) => Promise<boolean>;
};

async function defaultSendTelegramMessage(
  chatId: string,
  text: string,
  replyMarkup?: TelegramInlineMarkup,
): Promise<number | null> {
  if (!VALID_CHAT_ID.test(chatId) || EXCLUDED_TELEGRAM_CHAT_IDS.has(chatId)) return null;
  const token = await resolveBotToken();
  if (!token) return null;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 3900),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { result?: { message_id?: number } };
    return typeof body.result?.message_id === 'number' ? body.result.message_id : null;
  } catch {
    return null;
  }
}

async function defaultEditTelegramMessage(
  chatId: string,
  messageId: number,
  text: string,
): Promise<boolean> {
  if (!VALID_CHAT_ID.test(chatId) || EXCLUDED_TELEGRAM_CHAT_IDS.has(chatId)) return false;
  const token = await resolveBotToken();
  if (!token) return false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text: text.slice(0, 3900),
        reply_markup: { inline_keyboard: [] },
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function formatEurFromCents(cents: number): string {
  const euros = cents / 100;
  return Number.isInteger(euros) ? `${euros} €` : `${euros.toFixed(2).replace('.', ',')} €`;
}

function conditionShort(condition: string): string {
  if (condition === 'open_box') return 'Open Box';
  if (condition === 'used') return 'A+';
  return 'Neu';
}

function formatShortItemLine(item: PublishApprovalItem, includeStorage = true): string {
  const parts = [
    item.title.trim(),
    item.color?.trim() || null,
    includeStorage ? item.storage?.trim() || null : null,
    `${item.qty}×`,
    formatEurFromCents(item.priceCents),
  ].filter(Boolean);
  return parts.join(' · ');
}

export function buildApproverKeyboard(requestId: string): TelegramInlineMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: '✅ Freigeben & Veröffentlichen',
          callback_data: `apv:approve:${requestId}`,
        },
      ],
      [
        {
          text: '✏️ Überarbeitung anfordern',
          callback_data: `apv:revise:${requestId}`,
        },
        {
          text: '❌ Ablehnen',
          callback_data: `apv:deny:${requestId}`,
        },
      ],
    ],
  };
}

export function formatApproverApprovalCard(req: {
  requestNumber: number;
  submittedByEmail?: string | null;
  submittedByName?: string | null;
  aiVerdict: ReviewVerdict;
  items: PublishApprovalItem[];
}): string {
  const submitter = req.submittedByName || req.submittedByEmail || 'Admin';
  const lines: string[] = [
    `🛡️ Freigabe erforderlich (#${req.requestNumber})`,
    `👤 Eingereicht von: ${submitter}`,
    '',
  ];

  req.items.slice(0, 15).forEach((item, idx) => {
    lines.push(`${idx + 1}. ${formatShortItemLine(item, true)} (${conditionShort(item.condition)})`);
  });
  if (req.items.length > 15) {
    lines.push(`+ ${req.items.length - 15} weitere Artikel`);
  }

  lines.push('');
  const allIssues = req.items.flatMap((item) =>
    item.aiIssues.map((issue) => ({
      title: item.title,
      issue,
    })),
  );
  const allAutoFilled = [
    ...new Set(req.items.flatMap((item) => item.aiAutoFilled)),
  ];

  if (req.aiVerdict === 'ok' || allIssues.length === 0) {
    lines.push('✅ AI-Check OK');
  } else {
    lines.push(
      req.aiVerdict === 'critical'
        ? '🚨 AI-Warnungen (bitte genau prüfen!):'
        : '⚠️ AI-Hinweise:',
    );
    const ordered = [...allIssues].sort((a, b) =>
      a.issue.severity === b.issue.severity ? 0 : a.issue.severity === 'critical' ? -1 : 1,
    );
    for (const entry of ordered.slice(0, 6)) {
      const icon = entry.issue.severity === 'critical' ? '❗' : '•';
      const prefix = req.items.length > 1 ? `[${entry.title.slice(0, 24)}] ` : '';
      lines.push(`${icon} ${prefix}${entry.issue.messageDe}`);
    }
    if (ordered.length > 6) {
      lines.push(`… +${ordered.length - 6} weitere Hinweise`);
    }
  }

  if (allAutoFilled.length > 0) {
    lines.push(`✨ AI ergänzt (optionale Felder): ${allAutoFilled.join(', ')}`);
  }

  return lines.join('\n').slice(0, 3800);
}

export function formatStaffWaitingNotice(req: {
  requestNumber: number;
  aiVerdict: ReviewVerdict;
  items: PublishApprovalItem[];
}): string {
  const lines: string[] = [
    `⏳ Wartet auf Freigabe von Safi (#${req.requestNumber})`,
    '',
  ];
  for (const item of req.items.slice(0, 12)) {
    lines.push(`• ${formatShortItemLine(item, false)}`);
  }
  if (req.items.length > 12) {
    lines.push(`+ ${req.items.length - 12} weitere`);
  }
  if (req.aiVerdict === 'critical') {
    const firstCrit = req.items
      .flatMap((item) => item.aiIssues)
      .find((issue) => issue.severity === 'critical');
    if (firstCrit) {
      lines.push('');
      lines.push(`⚠️ AI-Hinweis: ${firstCrit.messageDe}`);
    }
  }
  return lines.join('\n').slice(0, 3800);
}

export function formatDecisionBroadcast(req: {
  requestNumber: number;
  status: PublishApprovalStatus;
  decidedByName?: string | null;
  decisionNote?: string | null;
  items: PublishApprovalItem[];
}): string {
  const actor = req.decidedByName || 'Safi';
  const header =
    req.status === 'approved'
      ? `✅ Veröffentlicht (freigegeben von ${actor}) · #${req.requestNumber}`
      : req.status === 'revision_requested'
        ? `✏️ Überarbeitung angefordert von ${actor} · #${req.requestNumber}`
        : `❌ Abgelehnt von ${actor} · #${req.requestNumber}`;

  const lines: string[] = [header, ''];
  for (const item of req.items.slice(0, 12)) {
    lines.push(`• ${formatShortItemLine(item, false)}`);
  }
  if (req.items.length > 12) {
    lines.push(`+ ${req.items.length - 12} weitere`);
  }
  if (req.decisionNote?.trim()) {
    lines.push('');
    lines.push(`💬 Kommentar: ${req.decisionNote.trim()}`);
  }
  return lines.join('\n').slice(0, 3800);
}

export function formatPendingSummaryText(requests: PublishApprovalRequestRecord[]): string {
  if (!requests.length) {
    return '✅ Aktuell warten keine Produkte auf Freigabe.';
  }
  const lines: string[] = [`⏳ Offene Freigaben (${requests.length}):`, ''];
  for (const req of requests.slice(0, 10)) {
    const badge = req.aiVerdict === 'critical' ? '🚨' : req.aiVerdict === 'warnings' ? '⚠️' : '✅';
    lines.push(`#${req.requestNumber} ${badge} (${req.items.length} Artikel)`);
    for (const item of req.items.slice(0, 5)) {
      lines.push(`  • ${formatShortItemLine(item, false)}`);
    }
    if (req.items.length > 5) {
      lines.push(`  + ${req.items.length - 5} weitere`);
    }
  }
  return lines.join('\n').slice(0, 3800);
}

function overallVerdict(verdicts: ReviewVerdict[]): ReviewVerdict {
  if (verdicts.includes('critical')) return 'critical';
  if (verdicts.includes('warnings')) return 'warnings';
  return 'ok';
}

export async function submitProductsForPublishApproval(
  input: {
    productIds: string[];
    submittedByEmail?: string | null;
    submittedByName?: string | null;
    source: PublishApprovalSource;
    draftId?: string | null;
    skipGemini?: boolean;
    sendTelegram?: boolean;
  },
  deps?: TelegramTransportDeps,
): Promise<{
  requestId: string;
  requestNumber: number;
  status: 'pending_approval';
  aiVerdict: ReviewVerdict;
  items: PublishApprovalItem[];
  telegramDelivered: { approvers: number; staff: number };
}> {
  const uniqueIds = [
    ...new Set(input.productIds.filter((id) => typeof id === 'string' && UUID_RE.test(id))),
  ];
  if (!uniqueIds.length) {
    throw new PublishApprovalError('no_products_selected', 400);
  }

  // Always guarantee products are inactive (never live) while awaiting approval.
  await query(
    `UPDATE products SET is_active = false, updated_at = now() WHERE id = ANY($1::uuid[])`,
    [uniqueIds],
  );

  // Run 4-eyes AI + deterministic review per product (bounded concurrency 3)
  const reviewedItems: PublishApprovalItem[] = [];
  const verdicts: ReviewVerdict[] = [];

  for (let i = 0; i < uniqueIds.length; i += 3) {
    const chunk = uniqueIds.slice(i, i + 3);
    const settled = await Promise.all(
      chunk.map((pid) =>
        reviewProductForPublication(pid, {
          skipGemini: input.skipGemini,
          persistAutoFill: true,
        }),
      ),
    );
    for (const { product, review } of settled) {
      verdicts.push(review.verdict);
      reviewedItems.push({
        productId: product.id,
        title: product.title,
        color: resolveProductColor(product),
        storage: resolveProductStorage(product),
        qty: Math.max(0, Math.trunc(product.stock)),
        priceCents: Math.max(0, Math.round(product.price * 100)),
        condition: product.condition ?? 'new',
        aiIssues: review.issues,
        aiAutoFilled: review.aiAutoFilledFields,
      });
    }
  }

  const aiVerdict = overallVerdict(verdicts);
  const aiSummary = {
    verdict: aiVerdict,
    itemCount: reviewedItems.length,
    criticalCount: reviewedItems.reduce(
      (sum, item) => sum + item.aiIssues.filter((i) => i.severity === 'critical').length,
      0,
    ),
    warningCount: reviewedItems.reduce(
      (sum, item) => sum + item.aiIssues.filter((i) => i.severity === 'warning').length,
      0,
    ),
    autoFilledFields: [...new Set(reviewedItems.flatMap((i) => i.aiAutoFilled))],
  };

  const created = await withTransaction(async (client) => {
    const reqRow = (
      await client.query(
        `INSERT INTO product_publish_requests
          (status, submitted_by_email, submitted_by_name, source, draft_id, ai_verdict, ai_summary)
         VALUES ('pending_approval', $1, $2, $3, $4::uuid, $5, $6::jsonb)
         RETURNING id, request_number`,
        [
          input.submittedByEmail ?? null,
          input.submittedByName ?? null,
          input.source,
          input.draftId && UUID_RE.test(input.draftId) ? input.draftId : null,
          aiVerdict,
          JSON.stringify(aiSummary),
        ],
      )
    ).rows[0] as { id: string; request_number: number };

    for (const item of reviewedItems) {
      await client.query(
        `INSERT INTO product_publish_request_items
          (request_id, product_id, title, color, storage, qty, price_cents, condition, ai_issues, ai_auto_filled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)`,
        [
          reqRow.id,
          item.productId,
          item.title,
          item.color,
          item.storage,
          item.qty,
          item.priceCents,
          item.condition,
          JSON.stringify(item.aiIssues),
          JSON.stringify(item.aiAutoFilled),
        ],
      );
    }

    return {
      requestId: reqRow.id,
      requestNumber: Number(reqRow.request_number),
    };
  });

  const telegramDelivered = { approvers: 0, staff: 0 };

  if (input.sendTelegram !== false) {
    const sendFn = deps?.sendMessage ?? defaultSendTelegramMessage;
    const approverIds = getApproverChatIds();
    const staffIds = getStaffViewerChatIds();

    const approverText = formatApproverApprovalCard({
      requestNumber: created.requestNumber,
      submittedByEmail: input.submittedByEmail,
      submittedByName: input.submittedByName,
      aiVerdict,
      items: reviewedItems,
    });
    const keyboard = buildApproverKeyboard(created.requestId);

    const refs: Record<string, number> = {};
    await Promise.all(
      approverIds.map(async (chatId) => {
        const msgId = await sendFn(chatId, approverText, keyboard);
        if (msgId != null) {
          refs[chatId] = msgId;
          telegramDelivered.approvers += 1;
        }
      }),
    );

    if (Object.keys(refs).length > 0) {
      await query(
        `UPDATE product_publish_requests
            SET telegram_message_refs = $2::jsonb, updated_at = now()
          WHERE id = $1`,
        [created.requestId, JSON.stringify(refs)],
      );
    }

    const staffText = formatStaffWaitingNotice({
      requestNumber: created.requestNumber,
      aiVerdict,
      items: reviewedItems,
    });

    await Promise.all(
      staffIds.map(async (chatId) => {
        const msgId = await sendFn(chatId, staffText);
        if (msgId != null) telegramDelivered.staff += 1;
      }),
    );
  }

  return {
    requestId: created.requestId,
    requestNumber: created.requestNumber,
    status: 'pending_approval',
    aiVerdict,
    items: reviewedItems,
    telegramDelivered,
  };
}

function mapItemRow(r: Record<string, unknown>): PublishApprovalItem {
  return {
    id: String(r.id),
    productId: String(r.product_id),
    title: String(r.title ?? ''),
    color: typeof r.color === 'string' ? r.color : null,
    storage: typeof r.storage === 'string' ? r.storage : null,
    qty: Number(r.qty ?? 0),
    priceCents: Number(r.price_cents ?? 0),
    condition: String(r.condition ?? 'new'),
    aiIssues: Array.isArray(r.ai_issues) ? (r.ai_issues as ReviewIssue[]) : [],
    aiAutoFilled: Array.isArray(r.ai_auto_filled) ? (r.ai_auto_filled as string[]) : [],
  };
}

export async function decidePublishApproval(
  input: {
    requestId: string;
    action: PublishApprovalAction;
    telegramUserId: string;
    telegramUserName?: string | null;
    note?: string | null;
    sendTelegram?: boolean;
  },
  deps?: TelegramTransportDeps,
): Promise<{
  ok: true;
  alreadyDecided: boolean;
  requestId: string;
  requestNumber: number;
  status: PublishApprovalStatus;
  decidedByName: string;
  items: PublishApprovalItem[];
}> {
  if (!UUID_RE.test(input.requestId)) {
    throw new PublishApprovalError('invalid_request_id', 400);
  }
  if (!['approve', 'revise', 'deny'].includes(input.action)) {
    throw new PublishApprovalError('invalid_action', 400);
  }
  if (!isPublishApprover(input.telegramUserId)) {
    throw new PublishApprovalError('forbidden', 403);
  }

  const nextStatus: PublishApprovalStatus =
    input.action === 'approve'
      ? 'approved'
      : input.action === 'revise'
        ? 'revision_requested'
        : 'denied';
  const actorName = approverDisplayName(input.telegramUserId, input.telegramUserName);
  const cleanNote = input.note?.trim() ? input.note.trim().slice(0, 600) : null;

  const promotions: Array<Parameters<typeof autoPublishProductPromotion>[0]> = [];

  const outcome = await withTransaction(async (client) => {
    const reqRes = await client.query(
      `SELECT * FROM product_publish_requests WHERE id = $1 FOR UPDATE`,
      [input.requestId],
    );
    const req = reqRes.rows[0] as Record<string, unknown> | undefined;
    if (!req) {
      throw new PublishApprovalError('not_found', 404);
    }

    const itemRows = (
      await client.query(
        `SELECT * FROM product_publish_request_items WHERE request_id = $1 ORDER BY created_at ASC`,
        [input.requestId],
      )
    ).rows as Array<Record<string, unknown>>;
    const items = itemRows.map(mapItemRow);

    if (req.status !== 'pending_approval') {
      return {
        alreadyDecided: true,
        requestId: String(req.id),
        requestNumber: Number(req.request_number),
        status: String(req.status) as PublishApprovalStatus,
        decidedByName: String(req.decided_by_name ?? actorName),
        decisionNote: typeof req.decision_note === 'string' ? req.decision_note : null,
        submittedByEmail: typeof req.submitted_by_email === 'string' ? req.submitted_by_email : null,
        submittedByName: typeof req.submitted_by_name === 'string' ? req.submitted_by_name : null,
        aiVerdict: (String(req.ai_verdict ?? 'ok') as ReviewVerdict),
        telegramMessageRefs: (req.telegram_message_refs && typeof req.telegram_message_refs === 'object'
          ? req.telegram_message_refs
          : {}) as Record<string, number>,
        items,
      };
    }

    await client.query(
      `UPDATE product_publish_requests
          SET status = $2,
              decided_by_telegram_id = $3,
              decided_by_name = $4,
              decision_note = COALESCE($5, decision_note),
              decided_at = now(),
              updated_at = now()
        WHERE id = $1 AND status = 'pending_approval'`,
      [input.requestId, nextStatus, String(input.telegramUserId).trim(), actorName, cleanNote],
    );

    const productIds = items.map((i) => i.productId);

    if (nextStatus === 'approved' && productIds.length > 0) {
      const activated = (
        await client.query(
          `UPDATE products
              SET is_active = true, updated_at = now()
            WHERE id = ANY($1::uuid[])
              AND import_metadata->>'catalogDeletedAt' IS NULL
            RETURNING id, title, subtitle, description, slug, images, price, compare_at_price`,
          [productIds],
        )
      ).rows as Array<Record<string, unknown>>;

      await client.query(
        `UPDATE inventory_skus
            SET is_active = true, updated_at = now()
          WHERE product_id = ANY($1::uuid[]) AND location = 'local'`,
        [productIds],
      );

      for (const p of activated) {
        const imgs = Array.isArray(p.images) ? (p.images as string[]) : [];
        promotions.push({
          id: String(p.id),
          title: String(p.title ?? ''),
          subtitle: typeof p.subtitle === 'string' ? p.subtitle : '',
          description: typeof p.description === 'string' ? p.description : '',
          slug: String(p.slug ?? ''),
          imageUrl: imgs[0] ?? null,
          price: Number(p.price ?? 0),
          compareAtPrice: p.compare_at_price != null ? Number(p.compare_at_price) : null,
          locale: 'de',
        });
      }

      if (typeof req.draft_id === 'string' && UUID_RE.test(req.draft_id)) {
        const draftRes = await client.query(
          `SELECT id, results FROM smartphone_editor_drafts WHERE id = $1 FOR UPDATE`,
          [req.draft_id],
        );
        const draftRow = draftRes.rows[0] as { id: string; results?: unknown } | undefined;
        if (draftRow && Array.isArray(draftRow.results)) {
          const idSet = new Set(productIds);
          const updatedResults = (draftRow.results as Array<Record<string, unknown>>).map((r) => {
            if (typeof r.productId === 'string' && idSet.has(r.productId) && r.channels && typeof r.channels === 'object') {
              const ch = { ...(r.channels as Record<string, unknown>) };
              if (ch.store === 'pending') ch.store = 'published';
              return { ...r, channels: ch };
            }
            return r;
          });
          await client.query(
            `UPDATE smartphone_editor_drafts SET results = $2::jsonb, updated_at = now() WHERE id = $1`,
            [req.draft_id, JSON.stringify(updatedResults)],
          );
        }
        await client.query(
          `UPDATE telegram_product_sessions
              SET status = 'published', updated_at = now()
            WHERE draft_id = $1 AND status = 'submitted'`,
          [req.draft_id],
        );
      }
    }

    return {
      alreadyDecided: false,
      requestId: String(req.id),
      requestNumber: Number(req.request_number),
      status: nextStatus,
      decidedByName: actorName,
      decisionNote: cleanNote,
      submittedByEmail: typeof req.submitted_by_email === 'string' ? req.submitted_by_email : null,
      submittedByName: typeof req.submitted_by_name === 'string' ? req.submitted_by_name : null,
      aiVerdict: (String(req.ai_verdict ?? 'ok') as ReviewVerdict),
      telegramMessageRefs: (req.telegram_message_refs && typeof req.telegram_message_refs === 'object'
        ? req.telegram_message_refs
        : {}) as Record<string, number>,
      items,
    };
  });

  if (!outcome.alreadyDecided) {
    if (outcome.status === 'approved') {
      await Promise.allSettled(
        promotions.map((product) =>
          autoPublishProductPromotion(
            product,
            product.compareAtPrice && product.compareAtPrice > (product.price ?? 0)
              ? 'discount'
              : 'new',
          ),
        ),
      );
      try {
        revalidatePath('/de/store');
        revalidatePath('/en/store');
        revalidatePath('/admin/products');
      } catch {
        // Safe outside Next.js request context (e.g. unit tests)
      }
    }

    if (input.sendTelegram !== false) {
      const sendFn = deps?.sendMessage ?? defaultSendTelegramMessage;
      const editFn = deps?.editMessage ?? defaultEditTelegramMessage;

      // Update BOTH approvers' cards to remove buttons & stamp decision
      const originalCard = formatApproverApprovalCard({
        requestNumber: outcome.requestNumber,
        submittedByEmail: outcome.submittedByEmail,
        submittedByName: outcome.submittedByName,
        aiVerdict: outcome.aiVerdict,
        items: outcome.items,
      });
      const stamp =
        outcome.status === 'approved'
          ? `\n\n✅ Freigegeben & veröffentlicht von ${outcome.decidedByName}`
          : outcome.status === 'revision_requested'
            ? `\n\n✏️ Überarbeitung angefordert von ${outcome.decidedByName}`
            : `\n\n❌ Abgelehnt von ${outcome.decidedByName}`;

      await Promise.all(
        Object.entries(outcome.telegramMessageRefs).map(([chatId, messageId]) =>
          typeof messageId === 'number'
            ? editFn(chatId, messageId, `${originalCard}${stamp}`)
            : Promise.resolve(false),
        ),
      );

      // Broadcast outcome to Mansoor + Safi + Jamshid
      const broadcastText = formatDecisionBroadcast({
        requestNumber: outcome.requestNumber,
        status: outcome.status,
        decidedByName: outcome.decidedByName,
        decisionNote: outcome.decisionNote,
        items: outcome.items,
      });
      const recipients = [...new Set([...getStaffViewerChatIds(), ...getApproverChatIds()])];
      await Promise.all(recipients.map((chatId) => sendFn(chatId, broadcastText)));
    }
  }

  return {
    ok: true,
    alreadyDecided: outcome.alreadyDecided,
    requestId: outcome.requestId,
    requestNumber: outcome.requestNumber,
    status: outcome.status,
    decidedByName: outcome.decidedByName,
    items: outcome.items,
  };
}

export async function attachPublishDecisionNote(
  input: {
    requestId: string;
    telegramUserId: string;
    note: string;
    sendTelegram?: boolean;
  },
  deps?: TelegramTransportDeps,
): Promise<{ ok: true; requestNumber: number }> {
  if (!UUID_RE.test(input.requestId)) throw new PublishApprovalError('invalid_request_id', 400);
  if (!isPublishApprover(input.telegramUserId)) throw new PublishApprovalError('forbidden', 403);
  const cleanNote = input.note.trim().slice(0, 600);
  if (!cleanNote) throw new PublishApprovalError('empty_note', 400);

  const updated = (
    await query(
      `UPDATE product_publish_requests
          SET decision_note = $2, updated_at = now()
        WHERE id = $1
        RETURNING request_number, status`,
      [input.requestId, cleanNote],
    )
  ).rows[0] as { request_number: number; status: string } | undefined;

  if (!updated) throw new PublishApprovalError('not_found', 404);

  if (input.sendTelegram !== false) {
    const sendFn = deps?.sendMessage ?? defaultSendTelegramMessage;
    const actor = approverDisplayName(input.telegramUserId);
    const text = `💬 Kommentar zu Freigabe #${updated.request_number} (${actor}):\n${cleanNote}`;
    const recipients = [
      ...new Set([...getStaffViewerChatIds(), ...getApproverChatIds()]),
    ].filter((id) => id !== String(input.telegramUserId).trim());
    await Promise.all(recipients.map((chatId) => sendFn(chatId, text)));
  }

  return { ok: true, requestNumber: Number(updated.request_number) };
}

export async function listPublishApprovals(options?: {
  status?: PublishApprovalStatus | 'all';
  limit?: number;
}): Promise<PublishApprovalRequestRecord[]> {
  const limit = Math.min(50, Math.max(1, options?.limit ?? 30));
  const statusFilter = options?.status && options.status !== 'all' ? options.status : null;
  const reqRows = (
    await query(
      `SELECT *
         FROM product_publish_requests
        WHERE ($1::text IS NULL OR status = $1)
        ORDER BY CASE WHEN status = 'pending_approval' THEN 0 ELSE 1 END, created_at DESC
        LIMIT $2`,
      [statusFilter, limit],
    )
  ).rows as Array<Record<string, unknown>>;

  if (!reqRows.length) return [];
  const reqIds = reqRows.map((r) => String(r.id));
  const itemRows = (
    await query(
      `SELECT *
         FROM product_publish_request_items
        WHERE request_id = ANY($1::uuid[])
        ORDER BY created_at ASC`,
      [reqIds],
    )
  ).rows as Array<Record<string, unknown>>;

  const itemsByReq = new Map<string, PublishApprovalItem[]>();
  for (const row of itemRows) {
    const rid = String(row.request_id);
    const list = itemsByReq.get(rid) ?? [];
    list.push(mapItemRow(row));
    itemsByReq.set(rid, list);
  }

  return reqRows.map((r) => ({
    id: String(r.id),
    requestNumber: Number(r.request_number),
    status: String(r.status) as PublishApprovalStatus,
    submittedByEmail: typeof r.submitted_by_email === 'string' ? r.submitted_by_email : null,
    submittedByName: typeof r.submitted_by_name === 'string' ? r.submitted_by_name : null,
    source: String(r.source ?? 'smartphone_editor') as PublishApprovalSource,
    draftId: typeof r.draft_id === 'string' ? r.draft_id : null,
    aiVerdict: String(r.ai_verdict ?? 'ok') as ReviewVerdict,
    aiSummary:
      r.ai_summary && typeof r.ai_summary === 'object'
        ? (r.ai_summary as Record<string, unknown>)
        : {},
    decisionNote: typeof r.decision_note === 'string' ? r.decision_note : null,
    decidedByTelegramId: typeof r.decided_by_telegram_id === 'string' ? r.decided_by_telegram_id : null,
    decidedByName: typeof r.decided_by_name === 'string' ? r.decided_by_name : null,
    decidedAt: r.decided_at ? new Date(String(r.decided_at)).toISOString() : null,
    telegramMessageRefs:
      r.telegram_message_refs && typeof r.telegram_message_refs === 'object'
        ? (r.telegram_message_refs as Record<string, number>)
        : {},
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
    items: itemsByReq.get(String(r.id)) ?? [],
  }));
}

export type EligibleDraftProduct = {
  id: string;
  title: string;
  brand: string | null;
  model: string | null;
  condition: string;
  color: string | null;
  storage: string | null;
  price: number;
  stock: number;
  updatedAt: string;
  alreadyPending: boolean;
};

export async function listDraftProductsForBatchApproval(limit = 60): Promise<EligibleDraftProduct[]> {
  const rows = (
    await query(
      `SELECT p.id, p.title, p.brand, p.model, p.condition, p.price, p.stock, p.variants, p.specs, p.updated_at,
              EXISTS (
                SELECT 1
                  FROM product_publish_request_items i
                  JOIN product_publish_requests r ON r.id = i.request_id
                 WHERE i.product_id = p.id AND r.status = 'pending_approval'
              ) AS already_pending
         FROM products p
        WHERE p.is_active = false
          AND p.catalog_enabled = true
          AND p.import_metadata->>'catalogDeletedAt' IS NULL
        ORDER BY p.updated_at DESC
        LIMIT $1`,
      [limit],
    )
  ).rows as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const variants = Array.isArray(r.variants) ? (r.variants as Array<Record<string, unknown>>) : [];
    const specs = (r.specs && typeof r.specs === 'object' ? r.specs : {}) as Record<string, unknown>;
    return {
      id: String(r.id),
      title: String(r.title ?? ''),
      brand: typeof r.brand === 'string' ? r.brand : null,
      model: typeof r.model === 'string' ? r.model : null,
      condition: String(r.condition ?? 'new'),
      color:
        (typeof variants[0]?.color === 'string' ? variants[0].color : null) ||
        (typeof specs.Farbe === 'string' ? specs.Farbe : null),
      storage:
        (typeof variants[0]?.storage === 'string' ? variants[0].storage : null) ||
        (typeof specs.Speicher === 'string' ? specs.Speicher : null),
      price: Number(r.price ?? 0),
      stock: Number(r.stock ?? 0),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
      alreadyPending: Boolean(r.already_pending),
    };
  });
}

export async function notifyLivePriceChanged(
  input: {
    productId: string;
    title: string;
    sku?: string | null;
    oldPrice: number;
    newPrice: number;
    actorEmail?: string | null;
  },
  deps?: TelegramTransportDeps,
): Promise<void> {
  const sendFn = deps?.sendMessage ?? defaultSendTelegramMessage;
  const approverIds = getApproverChatIds();
  const fmt = (v: number) => (Number.isInteger(v) ? `${v} €` : `${v.toFixed(2).replace('.', ',')} €`);
  const text = [
    '⚠️ Live-Preis geändert',
    `📱 ${input.title}`,
    input.sku ? `🏷 SKU: ${input.sku}` : null,
    `💶 ${fmt(input.oldPrice)} → ${fmt(input.newPrice)}`,
    input.actorEmail ? `👤 ${input.actorEmail}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  await Promise.all(approverIds.map((chatId) => sendFn(chatId, text)));
}
