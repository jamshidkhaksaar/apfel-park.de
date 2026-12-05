import { createHash, randomBytes } from 'node:crypto';
import { query, withTransaction, type TransactionClient } from '@/lib/db';
import {
  validateDocument,
  type PhoneDocument,
} from '@/lib/smartphone-editor/model';
import {
  telegramBlockers,
  newConversation,
  photoGuide,
  renderConversation,
  transition,
  tr,
  type BotView,
  type Conversation,
  type Locale,
} from './model';
import { acceptPhoto } from './photos';
import { createPhoneDraftInTransaction } from '@/lib/smartphone-editor/repository';
import { classifyCatalogOfferMatch, findModelCatalogCandidates } from '@/lib/catalog-offer-resolution';
import { normalizeTelegramOfferDocument } from './offer-content';
import { readOfferPresets } from '@/lib/product-offer-presets-repository';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { resolveUploadPath } from '@/lib/blob';
import { lookupScannedProduct, recordScannedProductSale } from '@/lib/product-scan-sale';
import { formatBatteryHealth } from '@/lib/product-offer-options';
import { confirmPhotoCorrection, handleWorkChat } from './chat';
import { telegramPhotoBlockers } from './photo-policy';

export const telegramProductsEnabled = (): boolean =>
  process.env.TELEGRAM_PRODUCTS_ENABLED === 'true';
export const digest = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
export type SessionRow = {
  id: string;
  member_id: string;
  draft_id: string;
  revision: number;
  state: Conversation;
  status: string;
  review_note: string | null;
  document: PhoneDocument;
  draft_revision: number;
};
export const event = async (
  client: Pick<TransactionClient, 'query'>,
  session: string | null,
  actor: string,
  type: string,
  details: Record<string, unknown> = {},
): Promise<void> => {
  await client.query(
    'INSERT INTO telegram_product_events(session_id,actor,event_type,details) VALUES($1,$2,$3,$4::jsonb)',
    [session, actor, type, JSON.stringify(details)],
  );
};
export const createInvite = async (
  label: string,
  actor: string,
): Promise<string> => {
  const token = randomBytes(24).toString('base64url');
  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO telegram_product_invites(token_hash,label,created_by,expires_at) VALUES($1,$2,$3,now()+interval '24 hours')`,
      [digest(token), label.slice(0, 80), actor],
    );
    await event(client, null, actor, 'invite_created');
  });
  return token;
};
export const enroll = async (
  telegramId: string,
  token: string,
  name: string,
  locale: Locale,
): Promise<void> => {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) throw new Error('invalid_invite');
  await withTransaction(async (client) => {
    const invite = (
      await client.query(
        'SELECT * FROM telegram_product_invites WHERE token_hash=$1 AND expires_at>now() FOR UPDATE',
        [digest(token)],
      )
    ).rows[0];
    if (!invite || invite.claimed_by) throw new Error('invalid_invite');
    const member = (
      await client.query(
        `INSERT INTO telegram_product_members(telegram_id,display_name,locale) VALUES($1,$2,$3) ON CONFLICT(telegram_id) DO NOTHING RETURNING id`,
        [telegramId, name.slice(0, 120), locale],
      )
    ).rows[0];
    if (!member) throw new Error('already_enrolled');
    await client.query(
      'UPDATE telegram_product_invites SET claimed_by=$2 WHERE token_hash=$1',
      [digest(token), member.id],
    );
    await event(
      client,
      null,
      `telegram:${telegramId}`,
      'enrollment_requested',
      { memberId: member.id },
    );
  });
};
export const readSession = async (
  client: Pick<TransactionClient, 'query'>,
  id: string,
  lock = false,
): Promise<SessionRow> => {
  const row = (
    await client.query(
      `SELECT s.*,d.document,d.revision AS draft_revision FROM telegram_product_sessions s JOIN smartphone_editor_drafts d ON d.id=s.draft_id WHERE s.id=$1 AND d.deleted_at IS NULL ${lock ? 'FOR UPDATE OF s,d' : ''}`,
      [id],
    )
  ).rows[0];
  if (!row) throw new Error('session_not_found');
  if (row.document.entries.some((entry: {telegramOfferContentVersion?:number})=>entry.telegramOfferContentVersion!==1))
    row.document=normalizeTelegramOfferDocument(row.document,await readOfferPresets(client));
  if (
    !row.document.entries.some(
      (entry: { id: string }) => entry.id === row.state.entryId,
    )
  )
    row.state.entryId = row.document.entries[0]?.id;
  if(row.state.guided===undefined && !row.state.updateOnly){
    row.state.guided=true;
    row.state.conditionChosen=!['category','brand','model','condition'].includes(row.state.stage);
    if(row.state.stage==='price' && !row.document.entries.find((entry: {id:string;stock:number})=>entry.id===row.state.entryId)?.stock)row.state.stage='stock';
  }
  return row as SessionRow;
};
export const viewSession = async (
  client: Pick<TransactionClient, 'query'>,
  row: SessionRow,
): Promise<BotView> => {
  const view = renderConversation(
    row.state,
    row.document,
    row.revision,
    row.status,
  );
  view.sessionId = row.id;
  view.workflowStage = row.state.stage;
  if (row.review_note) view.text = `${row.review_note}\n\n${view.text}`;
  if (row.state.stage === 'photos') {
    const assets = (
      await client.query(
        `SELECT a.id,a.status,a.kind,a.entry_id,a.requested_angle,a.edited_path IS NOT NULL AS edited,e.details->>'editingError' AS editing_error,e.details->>'retakeReason' AS retake_reason,e.details->>'skippedReason' AS skipped_reason FROM telegram_product_assets a LEFT JOIN LATERAL (SELECT details FROM telegram_product_events ev WHERE ev.session_id=a.session_id AND ev.event_type='photo_prepared' AND ev.details->>'assetId'=a.id::text ORDER BY ev.created_at DESC LIMIT 1) e ON true WHERE a.session_id=$1 AND a.entry_id=$2 AND a.status IN ('ready','failed','retake') ORDER BY a.created_at DESC LIMIT 12`,
        [row.id, row.state.entryId],
      )
    ).rows;
    // The guided flow shows exactly the photo awaiting a decision: retakes and
    // failed attempts replace each other instead of piling up in the chat.
    const photoAssets = row.state.guided
      ? assets.slice(0, 1)
      : [...assets].reverse();
    for (const asset of photoAssets) {
      if (asset.status === 'failed')
        view.buttons.unshift([
          {
            text: tr(
              row.state.locale,
              'Foto erneut prüfen',
              'Retry photo processing',
            ),
            action: `assetRetry:${asset.id}`,
          },
        ]);
      else if (asset.status === 'retake') {
        view.photos ??= [];
        view.photos.push({ id: asset.id, label: asset.kind, edited: false });
        view.buttons.unshift([
          {
            text: tr(
              row.state.locale,
              'Foto dennoch verwenden',
              'Use this photo anyway',
            ),
            action: `assetOriginal:${asset.id}`,
          },
        ]);
      } else if (asset.kind === 'device' || asset.kind === 'box') {
        view.photos ??= [];
        view.photos.push({ id: asset.id, label: asset.kind, edited: asset.edited });
        view.buttons.unshift(
          ...(asset.edited
            ? [
                [
                  {
                    text: tr(
                      row.state.locale,
                      'Bearbeitetes Foto verwenden',
                      'Use edited photo',
                    ),
                    action: `assetUse:${asset.id}`,
                  },
                ],
              ]
            : []),
          [
            {
              text: tr(row.state.locale, 'Original behalten', 'Keep original'),
              action: `assetOriginal:${asset.id}`,
            },
          ],
          [
            {
              text: tr(
                row.state.locale,
                'Bearbeitung wiederholen',
                'Retry editing',
              ),
              action: `assetRetry:${asset.id}`,
            },
          ],
        );
      }
    }
    if (row.state.guided) {
      const newest = photoAssets[0];
      if (newest?.status === 'retake') {
        const reason = newest.retake_reason ? ` ${newest.retake_reason}` : '';
        view.text = tr(
          row.state.locale,
          `⚠️ Diese Aufnahme wurde nicht akzeptiert:${reason} Bitte diese Seite erneut fotografieren.`,
          `⚠️ This photo was not accepted:${reason} Please take this side again.`,
        );
        view.buttons = view.buttons.filter((buttons) =>
          buttons.some(
            (button) =>
              button.action.startsWith('asset') || button.action === 'save',
          ),
        );
      } else if (newest?.status === 'ready') {
        view.text = tr(
          row.state.locale,
          '🔎 Foto prüfen: Original oder bearbeitete Vorschau wählen. Danach folgt automatisch die nächste Ansicht.',
          '🔎 Review the photo: choose the original or edited preview. The next view follows automatically.',
        );
        view.buttons = view.buttons.filter((buttons) =>
          buttons.some(
            (button) =>
              button.action.startsWith('asset') || button.action === 'save',
          ),
        );
      }
    }
    const unedited = photoAssets.find(
      (asset) =>
        asset.status === 'ready' &&
        ['device', 'box'].includes(asset.kind) &&
        !asset.edited,
    );
    if (unedited) {
      if (unedited.skipped_reason) {
        view.text = tr(
          row.state.locale,
          'ℹ️ Diese Aufnahme wurde unverändert gespeichert (Ansicht außerhalb des Studio-Rahmens). Original behalten oder neue Aufnahme senden.',
          'ℹ️ This photo was stored unchanged (a view outside the studio scope). Keep the original or send a new photo.',
        );
      } else {
        const reason =
          unedited.editing_error === 'research_rate_limited'
            ? tr(
                row.state.locale,
                'Das KI-Limit wurde erreicht.',
                'The AI rate limit was reached.',
              )
            : unedited.editing_error === 'photo_credits_depleted'
              ? tr(
                  row.state.locale,
                  'Das KI-Guthaben ist aufgebraucht.',
                  'The AI provider credits are depleted.',
                )
              : [
                    'photo_provider_access_denied',
                    'gemini_key_missing',
                    'photo_model_unavailable',
                  ].includes(unedited.editing_error)
                ? tr(
                    row.state.locale,
                    'Bitte den KI-Schlüssel und das Bildmodell in den Admin-Einstellungen prüfen.',
                    'Please check the AI key and image model in admin settings.',
                  )
                : tr(
                    row.state.locale,
                    'Es wurde kein bearbeitetes Foto erstellt.',
                    'No edited photo was created.',
                  );
        view.text =
          tr(
            row.state.locale,
            '⚠️ Studio-Bearbeitung fehlgeschlagen. ',
            '⚠️ Studio editing failed. ',
          ) +
          reason +
          '\n\n' +
          tr(
            row.state.locale,
            'Du siehst nur das Original. Bearbeitung wiederholen oder Original ausdrücklich behalten.',
            'You are seeing only the original. Retry editing or explicitly keep the original.',
          );
      }
    }
    view.pending =
      (
        await client.query(
          `SELECT 1 FROM telegram_product_jobs WHERE session_id=$1 AND status IN ('queued','processing') LIMIT 1`,
          [row.id],
        )
      ).rows.length > 0;
    if(row.state.guided && view.pending){
      const done=row.state.photoAngles?.[row.state.entryId]??[];
      const coverPending=photoGuide(row.document).every(angle=>done.includes(angle.key));
      view.text=coverPending
        ? tr(row.state.locale,'✨ Titelbild wird erstellt. Bitte warten…','✨ Creating the cover image. Please wait…')
        : tr(row.state.locale,'⏳ Foto wird geprüft und für die Vorschau vorbereitet. Bitte warten…','⏳ Checking the photo and preparing its preview. Please wait…');
      view.buttons=[[{text:tr(row.state.locale,'💾 Speichern & beenden','💾 Save & exit'),action:'save'}]];
    }
  }
  if(row.state.stage==='review' && row.state.guided){
    const urls=row.document.entries.flatMap(entry=>entry.photos.map(photo=>photo.url)).filter(Boolean);
    // The seller must be able to see the composed hero cover at the end of
    // the photo flow. Media groups are capped, so covers come first and the
    // newest photos win over legacy ones (older sessions can hold more
    // assets than the cap).
    const assets=(await client.query("SELECT id,status,kind FROM telegram_product_assets WHERE session_id=$1 AND kind IN ('device','cover') AND status IN ('approved','original') AND public_url=ANY($2::text[]) ORDER BY (kind='cover') DESC, created_at DESC LIMIT 6",[row.id,urls])).rows;
    view.gallery=assets.map(asset=>({id:asset.id,edited:asset.status==='approved'&&asset.kind==='device',caption:row.document.shared.title??''}));
  }
  if (row.state.stage === 'model') {
    const models = (
      await client.query(
        `SELECT DISTINCT model FROM products WHERE brand ILIKE $1 AND category=$2 AND model IS NOT NULL AND import_metadata->>'catalogDeletedAt' IS NULL ORDER BY model LIMIT 12`,
        [row.document.shared.brand ?? '', row.document.shared.category],
      )
    ).rows;
    view.buttons.unshift(
      ...models.map((m) => [{ text: m.model, action: `choose:${m.model}` }]),
    );
  }
  if (
    row.state.stage === 'versions' &&
    !row.state.editing &&
    row.document.entries.length === 1 &&
    !row.document.entries[0].price &&
    !row.document.entries[0].photos.some((p) => p.url)
  ) {
    const candidates = await findModelCatalogCandidates(client, {
      category: row.document.shared.category ?? 'smartphones',
      brand: row.document.shared.brand,
      model: row.document.shared.model,
      title: row.document.shared.title,
    });
    const byId = new Map<string, (typeof candidates)[number]>();
    for (const c of candidates) {
      if (c.variantCount <= 1 && !byId.has(c.id)) byId.set(c.id, c);
    }
    const sorted = [...byId.values()]
      .sort(
        (a, b) =>
          Number(b.condition === row.state.condition) -
            Number(a.condition === row.state.condition) ||
          a.title.localeCompare(b.title),
      )
      .slice(0, 10);
    if (sorted.length > 0 && !row.state.existingMode) {
      view.text = `${tr(
        row.state.locale,
        `✨ ${sorted.length} vorhandene(s) Angebot(e) im Shop gefunden — oben zum Aufstocken/Aktualisieren wählen oder neue Variante anlegen:`,
        `✨ Found ${sorted.length} existing offer(s) in shop — tap below to restock/update, or add a new variant:`,
      )}\n\n${view.text}`;
    }
    view.buttons.unshift(
      ...sorted.map((c) => {
        const cond =
          c.condition === 'new'
            ? 'Neu'
            : c.condition === 'open_box'
              ? 'Open-Box'
              : 'A+';
        const labelParts = [c.color, c.storage, cond].filter(Boolean).join(' · ') || c.title;
        return [
          {
            text: tr(
              row.state.locale,
              `📦 +${labelParts} · €${c.price.toFixed(0)} (${c.stock} Stk)`,
              `📦 +${labelParts} · €${c.price.toFixed(0)} (${c.stock} pcs)`,
            ),
            action: `existing:${c.id}`,
          },
        ];
      }),
    );
  }
  return view;
};
export type BotRequest = {
  telegramId: string;
  chatId: string;
  updateId?: number;
  sessionId?: string;
  revision?: number;
  action: string;
  text?: string;
  name?: string;
  locale?: Locale;
  token?: string;
};
export const validateBotRequest = (input: unknown): BotRequest => {
  const b = input as BotRequest;
  if (
    !b ||
    typeof b !== 'object' ||
    !/^[1-9]\d{0,15}$/.test(b.telegramId) ||
    b.chatId !== b.telegramId ||
    typeof b.action !== 'string' ||
    b.action.length > 160 ||
    (b.text !== undefined &&
      (typeof b.text !== 'string' || b.text.length > 2000)) ||
    (b.sessionId !== undefined && !/^[a-f0-9-]{36}$/i.test(b.sessionId)) ||
    (b.revision !== undefined &&
      (!Number.isSafeInteger(b.revision) || b.revision < 1)) ||
    (b.updateId !== undefined &&
      (!Number.isSafeInteger(b.updateId) || b.updateId < 0))
  )
    throw new Error('invalid_input');
  return b;
};
const loadScanPreviewBase64 = async (imagePath: string | null): Promise<string | undefined> => {
  if (!imagePath || !imagePath.startsWith('/uploads/')) return undefined;
  try {
    const local = resolveUploadPath(imagePath);
    if (!local) return undefined;
    const raw = await readFile(local);
    const jpeg = await sharp(raw, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 82 })
      .toBuffer();
    return jpeg.toString('base64');
  } catch {
    return undefined;
  }
};

const renderMainMenu = (locale: Locale, hasOpenDraft: boolean): BotView => ({
  scanMode: false,
  revision: 1,
  text: tr(
    locale,
    '📋 Hauptmenü · Apfel Park\nWähle eine Aktion:',
    '📋 Main menu · Apfel Park\nChoose an action:',
  ),
  buttons: [
    ...(hasOpenDraft ? [[{ text: tr(locale, '▶️ Offenen Entwurf fortsetzen', '▶️ Resume open draft'), action: 'resume' }]] : []),
    [{ text: tr(locale, '📦 Barcode scannen · فروش (-1)', '📦 Scan barcode · فروخته شد (-1)'), action: 'scan_menu' }],
    [{ text: tr(locale, '➕ Produkt hinzufügen', '➕ Add product'), action: 'new' }],
    [{ text: tr(locale, '🔄 Bestand / Preis aktualisieren', '🔄 Update stock / price'), action: 'new_update' }],
    [{ text: tr(locale, '📋 Meine Entwürfe', '📋 My drafts'), action: 'list' }],
    [{ text: 'Deutsch', action: 'language:de' }, { text: 'English', action: 'language:en' }],
  ],
});

const renderScanPrompt = (locale: Locale, note?: string): BotView => ({
  scanMode: true,
  revision: 1,
  text: [
    note,
    tr(
      locale,
      '📦 Barcode-Scan · فروش سریع (-1)\nSende die SKU, EAN oder Label-Code (z. B. LB-…) als Text/Scanner — oder fotografiere den Barcode.',
      '📦 Barcode Scan · Quick Sold (-1)\nScan or type SKU, EAN or Label code (e.g. LB-…) — or send a photo of the barcode.',
    ),
  ].filter(Boolean).join('\n\n'),
  buttons: [
    [{ text: tr(locale, '🏠 Hauptmenü', '🏠 Main menu'), action: 'menu' }],
  ],
});

export const verifyTelegramMemberAction = async (
  body: BotRequest,
  isMutation: boolean,
): Promise<{ locale: Locale; memberId: string; replay: boolean }> =>
  withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `telegram:${body.telegramId}`,
    ]);
    const member = (
      await client.query(
        'SELECT id,locale,status FROM telegram_product_members WHERE telegram_id=$1 FOR UPDATE',
        [body.telegramId],
      )
    ).rows[0];
    if (!member || member.status !== 'active') throw new Error('membership_required');
    await client.query(
      'UPDATE telegram_product_members SET last_seen_at=now() WHERE id=$1',
      [member.id],
    );
    let replay = false;
    if (isMutation) {
      if (body.updateId === undefined) throw new Error('update_id_required');
      const prior = (
        await client.query(
          'SELECT request_hash FROM telegram_product_updates WHERE telegram_id=$1 AND update_id=$2',
          [body.telegramId, body.updateId],
        )
      ).rows[0];
      const hash = digest(JSON.stringify(body));
      if (prior) {
        if (prior.request_hash !== hash) throw new Error('update_conflict');
        replay = true;
      } else {
        const count = (
          await client.query(
            `SELECT count(*)::int AS n FROM telegram_product_updates WHERE telegram_id=$1 AND created_at>now()-interval '1 minute'`,
            [body.telegramId],
          )
        ).rows[0].n;
        if (count >= 60) throw new Error('too_many_requests');
        await client.query(
          'INSERT INTO telegram_product_updates(telegram_id,update_id,request_hash) VALUES($1,$2,$3)',
          [body.telegramId, body.updateId, hash],
        );
      }
    }
    return { locale: member.locale as Locale, memberId: String(member.id), replay };
  });

export const handleBotAction = async (body: BotRequest): Promise<BotView> => {
  if (body.action === 'chat') return handleWorkChat(body);
  if (body.action === 'enroll') {
    await enroll(
      body.telegramId,
      body.token ?? '',
      body.name ?? '',
      body.locale === 'en' ? 'en' : 'de',
    );
    return {
      text: tr(
        body.locale ?? 'de',
        'Anfrage gespeichert. Der Inhaber muss deinen Zugang freigeben.',
        'Request saved. The owner must approve your access.',
      ),
      buttons: [],
      revision: 1,
    };
  }
  if (body.action === 'scan_menu') {
    const { locale } = await verifyTelegramMemberAction(body, false);
    return renderScanPrompt(locale);
  }
  if (body.action === 'scan_lookup') {
    const { locale } = await verifyTelegramMemberAction(body, false);
    const code = body.text?.trim() ?? '';
    const item = code.length >= 3 ? await lookupScannedProduct(code) : null;
    if (!item) {
      return renderScanPrompt(
        locale,
        tr(locale, `❌ Kein Produkt für „${code}“ gefunden.`, `❌ No product found for “${code}”.`),
      );
    }
    const bat = formatBatteryHealth(item.batteryHealth, item.batteryHealthRange ?? undefined);
    const details = [item.color, item.storage, item.condition, bat ? `Akku ${bat}` : ''].filter(Boolean).join(' · ');
    const summary = [
      `📦 ${item.title}`,
      details || null,
      `🏷 SKU: ${item.sku ?? '—'}`,
      `💶 €${item.price.toFixed(2)} · 📊 Bestand / Stock: ${item.stock}`,
      !item.canSell || item.stock <= 0 || !item.sku
        ? tr(locale, '⚠️ Nicht auf Lager oder kein Lager-SKU.', '⚠️ Out of stock or missing stock SKU.')
        : tr(locale, 'Zum Buchen von −1 & فروخته شد drücken:', 'Tap below to deduct −1 & notify team (فروخته شد):'),
    ].filter(Boolean).join('\n');
    const scanPhoto = await loadScanPreviewBase64(item.image);
    return {
      scanMode: true,
      ...(scanPhoto ? { scanPhoto } : {}),
      revision: 1,
      text: summary,
      buttons: [
        ...(item.canSell && item.stock > 0 && item.sku
          ? [[{
              text: tr(
                locale,
                `✅ Verkauft −1 (فروخته شد) · €${item.price.toFixed(2)}`,
                `✅ Sold −1 (فروخته شد) · €${item.price.toFixed(2)}`,
              ),
              action: `scanSell:${item.sku}`,
            }]]
          : []),
        [{ text: tr(locale, '🔍 Nächster Barcode', '🔍 Scan another'), action: 'scan_menu' }],
        [{ text: tr(locale, '🏠 Hauptmenü', '🏠 Main menu'), action: 'menu' }],
      ],
    };
  }
  if (body.action.startsWith('scanSell:')) {
    const sku = body.action.slice(9).trim();
    const { locale, replay } = await verifyTelegramMemberAction(body, true);
    if (!sku) throw new Error('invalid_action');
    if (replay) {
      return renderScanPrompt(
        locale,
        tr(locale, '✅ Verkauf wurde bereits verbucht.', '✅ Sale already recorded.'),
      );
    }
    try {
      const sale = await recordScannedProductSale({
        codeOrSku: sku,
        actor: `telegram:${body.telegramId}`,
        idempotencyKey: `tg-scan:${body.telegramId}:${body.updateId}`,
        source: 'telegram_scan',
        notifyTelegram: true,
      });
      const tgInfo = sale.telegram.recipients > 0
        ? `Telegram ✓ (${sale.telegram.sent}/${sale.telegram.recipients})`
        : tr(locale, 'Keine aktiven Mitglieder', 'No active members');
      return renderScanPrompt(
        locale,
        tr(
          locale,
          `✅ فروخته شد (-1 gebucht)\n${sale.product.title}\nNeuer Bestand: ${sale.snapshot.available} · ${tgInfo}`,
          `✅ فروخته شد (-1 recorded)\n${sale.product.title}\nNew stock: ${sale.snapshot.available} · ${tgInfo}`,
        ),
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'scan_sell_failed';
      return renderScanPrompt(
        locale,
        msg === 'insufficient_stock'
          ? tr(locale, '⚠️ Ausverkauft (Bestand 0).', '⚠️ Out of stock (0 remaining).')
          : tr(locale, `❌ Konnte nicht gebucht werden (${msg}).`, `❌ Could not record sale (${msg}).`),
      );
    }
  }
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `telegram:${body.telegramId}`,
    ]);
    const member = (
      await client.query(
        'SELECT * FROM telegram_product_members WHERE telegram_id=$1 FOR UPDATE',
        [body.telegramId],
      )
    ).rows[0];
    if (!member || member.status !== 'active')
      throw new Error('membership_required');
    await client.query(
      'UPDATE telegram_product_members SET last_seen_at=now() WHERE id=$1',
      [member.id],
    );
    const locale: Locale = member.locale;
    await client.query(
      `UPDATE telegram_product_sessions s
          SET status = 'cancelled', updated_at = now()
        WHERE s.member_id = $1
          AND s.status IN ('collecting', 'changes_requested')
          AND NOT EXISTS (
            SELECT 1 FROM smartphone_editor_drafts d
             WHERE d.id = s.draft_id AND d.deleted_at IS NULL
          )`,
      [member.id],
    );
    const mutations = !['status', 'resume', 'list', 'menu', 'scan_menu', 'scan_lookup'].includes(body.action);
    let replay = false;
    if (mutations) {
      if (body.updateId === undefined) throw new Error('update_id_required');
      const prior = (
        await client.query(
          'SELECT request_hash FROM telegram_product_updates WHERE telegram_id=$1 AND update_id=$2',
          [body.telegramId, body.updateId],
        )
      ).rows[0];
      const hash = digest(JSON.stringify(body));
      if (prior) {
        if (prior.request_hash !== hash) throw new Error('update_conflict');
        replay = true;
      } else {
        const count = (
          await client.query(
            `SELECT count(*)::int AS n FROM telegram_product_updates WHERE telegram_id=$1 AND created_at>now()-interval '1 minute'`,
            [body.telegramId],
          )
        ).rows[0].n;
        if (count >= 60) throw new Error('too_many_requests');
        await client.query(
          'INSERT INTO telegram_product_updates(telegram_id,update_id,request_hash) VALUES($1,$2,$3)',
          [body.telegramId, body.updateId, hash],
        );
      }
    }
    if (body.action === 'menu') {
      const open = (
        await client.query(
          `SELECT s.id FROM telegram_product_sessions s JOIN smartphone_editor_drafts d ON d.id=s.draft_id WHERE s.member_id=$1 AND s.status IN ('collecting','changes_requested') AND d.deleted_at IS NULL LIMIT 1`,
          [member.id],
        )
      ).rows[0];
      return renderMainMenu(locale, Boolean(open));
    }
    if (body.action === 'list') {
      const rows = (
        await client.query(
          `SELECT s.id,s.status,d.document->'shared'->>'title' AS title FROM telegram_product_sessions s JOIN smartphone_editor_drafts d ON d.id=s.draft_id WHERE s.member_id=$1 AND d.deleted_at IS NULL ORDER BY s.updated_at DESC LIMIT 20`,
          [member.id],
        )
      ).rows;
      return {
        text: tr(locale, 'Meine Entwürfe', 'My drafts'),
        revision: 1,
        buttons: [
          ...rows.map((r) => [
            {
              text: `${r.title || '…'} · ${r.status}`,
              action: `session:${r.id}`,
            },
          ]),
          [{ text: tr(locale, 'Neues Produkt', 'New product'), action: 'new' }],
        ],
      };
    }
    if (body.action.startsWith('language:')) {
      if (!['de', 'en'].includes(body.action.slice(9)))
        throw new Error('invalid_action');
      await client.query(
        'UPDATE telegram_product_members SET locale=$2 WHERE id=$1',
        [member.id, body.action.slice(9)],
      );
      return {
        text: body.action.endsWith('de')
          ? 'Deutsch gespeichert.'
          : 'English saved.',
        revision: 1,
        buttons: [[{ text: 'Start', action: 'new' }]],
      };
    }
    const requested = body.action.startsWith('session:')
      ? body.action.slice(8)
      : body.sessionId;
    let id = requested;
    if (!id)
      id = (
        await client.query(
          `SELECT s.id FROM telegram_product_sessions s JOIN smartphone_editor_drafts d ON d.id=s.draft_id WHERE s.member_id=$1 AND d.deleted_at IS NULL ORDER BY (s.status IN ('collecting','changes_requested')) DESC,s.updated_at DESC LIMIT 1`,
          [member.id],
        )
      ).rows[0]?.id;
    if (['new','new_update'].includes(body.action) && !replay) {
      const open = (
        await client.query(
          `SELECT s.id,s.state FROM telegram_product_sessions s JOIN smartphone_editor_drafts d ON d.id=s.draft_id WHERE s.member_id=$1 AND s.status IN ('collecting','changes_requested') AND d.deleted_at IS NULL`,
          [member.id],
        )
      ).rows[0];
      if (open) {
        if(body.action==='new_update' && !open.state?.existingMode)throw new Error('another_draft_is_open');
        id = open.id;
      }
      else {
        const initial = newConversation(locale);
        if(body.action==='new_update')initial.state.existingMode=true;
        const draft = (
          await client.query(
            'INSERT INTO smartphone_editor_drafts(document,created_by,updated_by) VALUES($1,$2,$2) RETURNING id',
            [JSON.stringify(initial.document), `telegram:${body.telegramId}`],
          )
        ).rows[0];
        const session = (
          await client.query(
            'INSERT INTO telegram_product_sessions(member_id,draft_id,state) VALUES($1,$2,$3) RETURNING id',
            [member.id, draft.id, JSON.stringify(initial.state)],
          )
        ).rows[0];
        initial.document.telegramSessionId = session.id;
        await client.query(
          'UPDATE smartphone_editor_drafts SET document=$2 WHERE id=$1',
          [draft.id, JSON.stringify(initial.document)],
        );
        id = session.id;
        await event(
          client,
          id!,
          `telegram:${body.telegramId}`,
          'session_created',
        );
      }
    }
    if (!id)
      return {
        text: tr(
          locale,
          'Willkommen bei Apfel Park.',
          'Welcome to Apfel Park.',
        ),
        revision: 1,
        buttons: [
          [
            {
              text: tr(locale, '📦 Barcode scannen · فروش (-1)', '📦 Scan barcode · فروخته شد (-1)'),
              action: 'scan_menu',
            },
          ],
          [
            {
              text: tr(locale, 'Produkt hinzufügen', 'Add product'),
              action: 'new',
            },
          ],
          [
            { text: 'Deutsch', action: 'language:de' },
            { text: 'English', action: 'language:en' },
          ],
        ],
      };
    const row = await readSession(client, id, true);
    if (row.member_id !== member.id) throw new Error('forbidden');
    row.state.locale = locale;
    if (
      replay ||
      ['new', 'new_update', 'status', 'resume'].includes(body.action) ||
      body.action.startsWith('session:')
    )
      return viewSession(client, row);
    if (body.action.startsWith('language:')) return viewSession(client, row);
    if (!['collecting', 'changes_requested'].includes(row.status))
      throw new Error('submission_locked');
    if (body.revision !== row.revision) throw new Error('stale_action');
    if (body.action === 'save')
      return {
        text: tr(
          locale,
          'Gespeichert. Mit /resume fortsetzen.',
          'Saved. Continue with /resume.',
        ),
        revision: row.revision,
        sessionId: row.id,
        buttons: [
          [{ text: tr(locale, 'Fortsetzen', 'Resume'), action: 'resume' }],
          [{ text: tr(locale, 'Meine Entwürfe', 'My drafts'), action: 'list' }],
        ],
      };
    if (body.action.startsWith('photoFix:')) {
      const proposal = body.action.slice(9);
      if (!/^[a-f0-9-]{36}$/i.test(proposal)) throw new Error('invalid_action');
      await confirmPhotoCorrection(client, row, proposal, `telegram:${body.telegramId}`);
      return viewSession(client, await readSession(client, row.id));
    }
    if (body.action.startsWith('existing:')) {
      if (
        row.state.stage !== 'versions' ||
        row.document.entries.length !== 1 ||
        row.document.entries[0].price ||
        row.document.entries[0].photos.some((p) => p.url)
      )
        throw new Error('invalid_action');
      const productId = body.action.slice(9);
      if (!/^[a-f0-9-]{36}$/i.test(productId)) throw new Error('invalid_input');
      const product = (
        await client.query(
          `SELECT id FROM products WHERE id=$1 AND lower(btrim(brand))=lower(btrim($2)) AND category=$3 AND coalesce(import_metadata->>'catalogDeletedAt','')=''`,
          [
            productId,
            row.document.shared.brand ?? '',
            row.document.shared.category ?? 'smartphones',
          ],
        )
      ).rows[0];
      if (!product) throw new Error('offer_not_found');
      const draft = await createPhoneDraftInTransaction(
        client,
        `telegram:${body.telegramId}`,
        productId,
        true,
      );
      if (draft.document.entries.length !== 1)
        throw new Error('legacy_offer_requires_admin');
      draft.document.telegramSessionId = row.id;
      draft.document.telegramUpdateOnly = true;
      row.state.condition = draft.document.entries[0].condition;
      row.state.entryId = draft.document.entries[0].id;
      row.state.existingStock = draft.document.entries[0].stock;
      delete row.state.stockDelta;
      row.state.updateOnly = true;
      row.state.stage = 'price';
      await client.query(
        'UPDATE smartphone_editor_drafts SET document=$2 WHERE id=$1',
        [draft.id, JSON.stringify(draft.document)],
      );
      await client.query(
        'UPDATE smartphone_editor_drafts SET deleted_at=now() WHERE id=$1',
        [row.draft_id],
      );
      await client.query(
        'UPDATE telegram_product_sessions SET draft_id=$2,state=$3,revision=revision+1,updated_at=now() WHERE id=$1',
        [id, draft.id, JSON.stringify(row.state)],
      );
      await event(
        client,
        id,
        `telegram:${body.telegramId}`,
        'existing_offer_selected',
        { productId },
      );
      return viewSession(client, await readSession(client, id));
    }
    if (body.action === 'matchUseExisting') {
      if (row.state.stage !== 'match_confirm' || !row.state.autoMatch) {
        throw new Error('invalid_action');
      }
      const typed = row.document.entries.find((e) => e.id === row.state.entryId);
      if (!typed) throw new Error('entry_not_found');
      const matchedId = row.state.autoMatch.productId;
      const draft = await createPhoneDraftInTransaction(
        client,
        `telegram:${body.telegramId}`,
        matchedId,
        true,
      );
      if (draft.document.entries.length !== 1) {
        throw new Error('legacy_offer_requires_admin');
      }
      const existingEntry = draft.document.entries[0];
      const baseStock = existingEntry.stock;
      existingEntry.stock = baseStock + Math.max(0, typed.stock);
      if (typed.price > 0) existingEntry.price = typed.price;
      draft.document.telegramSessionId = row.id;
      draft.document.telegramUpdateOnly = true;
      row.state.condition = existingEntry.condition;
      row.state.entryId = existingEntry.id;
      row.state.existingStock = baseStock;
      row.state.stockDelta = Math.max(0, typed.stock);
      row.state.updateOnly = true;
      row.state.stage = 'review';
      delete row.state.autoMatch;
      delete row.state.nextStageAfterMatch;
      draft.document.step = 6;
      await client.query(
        'UPDATE smartphone_editor_drafts SET document=$2 WHERE id=$1',
        [draft.id, JSON.stringify(draft.document)],
      );
      await client.query(
        'UPDATE smartphone_editor_drafts SET deleted_at=now() WHERE id=$1',
        [row.draft_id],
      );
      await client.query(
        'UPDATE telegram_product_sessions SET draft_id=$2,state=$3,revision=revision+1,updated_at=now() WHERE id=$1',
        [id, draft.id, JSON.stringify(row.state)],
      );
      await event(client, id, `telegram:${body.telegramId}`, 'auto_matched_existing_offer', {
        productId: matchedId,
        addedStock: Math.max(0, typed.stock),
        price: existingEntry.price,
      });
      return viewSession(client, await readSession(client, id));
    }
    if (body.action.startsWith('asset')) {
      if (row.state.stage !== 'photos') throw new Error('invalid_action');
      const [action, assetId] = body.action.split(':');
      if (!/^[a-f0-9-]{36}$/i.test(assetId ?? ''))
        throw new Error('invalid_action');
      if (action === 'assetRetry') {
        if (
          (
            await client.query(
              `SELECT count(*)::int AS n FROM telegram_product_jobs j JOIN telegram_product_sessions s ON s.id=j.session_id WHERE s.member_id=$1 AND j.kind='photo' AND j.created_at>now()-interval '1 day'`,
              [member.id],
            )
          ).rows[0].n >= 100
        )
          throw new Error('too_many_requests');
        const asset = (
          await client.query(
            `UPDATE telegram_product_assets SET status='queued' WHERE id=$1 AND session_id=$2 AND status IN ('ready','failed') RETURNING id`,
            [assetId, id],
          )
        ).rows[0];
        if (!asset) throw new Error('asset_not_ready');
        await client.query(
          `INSERT INTO telegram_product_jobs(session_id,kind,payload) VALUES($1,'photo',$2)`,
          [id, JSON.stringify({ assetId })],
        );
      } else if (action === 'assetUse' || action === 'assetOriginal')
        await acceptPhoto(
          client,
          id,
          assetId,
          action === 'assetUse',
          `telegram:${body.telegramId}`,
        );
      else throw new Error('invalid_action');
      await client.query(
        'UPDATE telegram_product_sessions SET revision=revision+1,updated_at=now() WHERE id=$1',
        [id],
      );
      return viewSession(client, await readSession(client, id));
    }
    if (
      (
        await client.query(
          `SELECT count(*)::int AS n FROM telegram_product_assets WHERE session_id=$1 AND status IN ('queued','ready')`,
          [id],
        )
      ).rows[0].n > 0 &&
      body.action === 'submit'
    )
      throw new Error('review_pending_photos');
    const result = transition(row.state, row.document, body,
      ['price', 'notes', 'accessories', 'accessory_custom'].includes(row.state.stage) ? await readOfferPresets(client) : undefined);
    const transitionedEntry = result.document.entries.find((e) => e.id === result.state.entryId);
    if (
      !result.state.updateOnly &&
      !result.state.singleField &&
      !result.state.autoMatch &&
      row.state.stage !== result.state.stage &&
      ['notes', 'accessories', 'photos'].includes(result.state.stage) &&
      transitionedEntry &&
      !transitionedEntry.sourceProductId &&
      transitionedEntry.price > 0
    ) {
      const candidates = await findModelCatalogCandidates(client, {
        category: String(result.document.shared.category ?? 'smartphones'),
        brand: result.document.shared.brand,
        model: result.document.shared.model,
        title: result.document.shared.title,
      });
      const resolution = classifyCatalogOfferMatch(
        {
          category: String(result.document.shared.category ?? 'smartphones'),
          brand: result.document.shared.brand,
          model: result.document.shared.model,
          title: result.document.shared.title,
          condition: transitionedEntry.condition,
          color: transitionedEntry.color,
          storage: transitionedEntry.storage,
          configuration: transitionedEntry.configuration ?? null,
          batteryHealth: transitionedEntry.batteryHealth,
          batteryHealthMax: transitionedEntry.batteryHealthMax,
        },
        candidates,
      );
      if (resolution.kind === 'exact_offer' && resolution.candidate.variantCount <= 1) {
        result.state.nextStageAfterMatch = result.state.stage;
        result.state.stage = 'match_confirm';
        result.state.autoMatch = {
          productId: resolution.candidate.id,
          title: resolution.candidate.title,
          price: resolution.candidate.price,
          stock: resolution.candidate.stock,
          sku: resolution.candidate.sku ?? '',
          color: resolution.candidate.color,
          storage: resolution.candidate.storage,
          condition: resolution.candidate.condition,
        };
      } else if (resolution.kind === 'next_variant') {
        const tpl = resolution.templateCandidate;
        if (!result.document.shared.description && tpl.description) result.document.shared.description = tpl.description;
        if (!result.document.shared.specs?.length && tpl.specs.length) result.document.shared.specs = tpl.specs;
        if (!result.document.shared.featureBullets?.length && tpl.featureBullets.length) result.document.shared.featureBullets = tpl.featureBullets;
        if (!result.document.shared.manufacturer && tpl.manufacturer) result.document.shared.manufacturer = tpl.manufacturer;
        if (!result.document.shared.euResponsiblePerson && tpl.euResponsiblePerson) result.document.shared.euResponsiblePerson = tpl.euResponsiblePerson;
        if (!result.document.shared.eprelId && tpl.eprelId) result.document.shared.eprelId = tpl.eprelId;
        if (!result.document.shared.energyLabel && tpl.energyLabel) result.document.shared.energyLabel = tpl.energyLabel;
        if (!result.document.shared.batteryDetails && tpl.batteryDetails) result.document.shared.batteryDetails = tpl.batteryDetails;
      }
    }
    validateDocument(result.document);
    await client.query(
      `UPDATE smartphone_editor_drafts SET document=$2,revision=revision+1,updated_by=$3,updated_at=now() WHERE id=$1`,
      [
        row.draft_id,
        JSON.stringify(result.document),
        `telegram:${body.telegramId}`,
      ],
    );
    const status = result.submit
      ? 'submitted'
      : result.cancel
        ? 'cancelled'
        : row.status;
    await client.query(
      `UPDATE telegram_product_sessions SET state=$2,revision=revision+1,status=$3,updated_at=now(),submitted_at=CASE WHEN $3='submitted' THEN now() ELSE submitted_at END,submitted_revision=CASE WHEN $3='submitted' THEN $4 ELSE submitted_revision END WHERE id=$1`,
      [id, JSON.stringify(result.state), status, row.draft_revision + 1],
    );
    if (result.research) {
      const recent = (
        await client.query(
          `SELECT count(*)::int AS n FROM telegram_product_jobs j JOIN telegram_product_sessions s ON s.id=j.session_id WHERE s.member_id=$1 AND j.kind='research' AND j.created_at>now()-interval '1 hour'`,
          [member.id],
        )
      ).rows[0].n;
      if (recent >= 20) throw new Error('too_many_requests');
      const busy = (
        await client.query(
          `SELECT 1 FROM telegram_product_jobs WHERE session_id=$1 AND kind='research' AND status IN ('queued','processing') LIMIT 1`,
          [id],
        )
      ).rows.length;
      if (busy) throw new Error('research_in_progress');
      await client.query(
        `INSERT INTO telegram_product_jobs(session_id,kind,payload) VALUES($1,'research',$2)`,
        [
          id,
          JSON.stringify({
            query: `${result.document.shared.brand} ${result.document.shared.model}`,
            condition: result.state.condition,
            category: result.document.shared.category,
          }),
        ],
      );
    }
    if (result.submit || result.cancel)
      await event(
        client,
        id,
        `telegram:${body.telegramId}`,
        result.submit ? 'submitted' : 'cancelled',
        { revision: row.draft_revision + 1 },
      );
    if (result.cancel)
      await client.query(
        `UPDATE telegram_product_jobs SET status='cancelled',lease=null,lease_until=null WHERE session_id=$1 AND status IN ('queued','processing')`,
        [id],
      );
    return viewSession(client, await readSession(client, id));
  });
};

export const listTelegramSubmissions = async (history = false) => {
  if (!telegramProductsEnabled()) return [];
  const rows = (
    await query(
      `SELECT s.id,s.draft_id,s.status,s.review_note,s.updated_at,s.state,d.deleted_at IS NOT NULL AS archived,m.display_name,m.telegram_id::text,d.revision,d.document,d.results,coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'kind',a.kind,'edited',a.edited_path IS NOT NULL,'sourceType',a.source_type,'photoPolicyVersion',a.photo_policy_version,'publicUrl',a.public_url)) FROM telegram_product_assets a WHERE a.session_id=s.id AND a.safe_path IS NOT NULL),'[]'::jsonb) AS assets,coalesce((SELECT jsonb_agg(e) FROM (SELECT event_type,actor,created_at FROM telegram_product_events WHERE session_id=s.id ORDER BY created_at DESC LIMIT 20) e),'[]'::jsonb) AS events FROM telegram_product_sessions s JOIN telegram_product_members m ON m.id=s.member_id JOIN smartphone_editor_drafts d ON d.id=s.draft_id WHERE ${history ? "s.status IN ('published','rejected','cancelled')" : "d.deleted_at IS NULL AND s.status IN ('submitted','changes_requested')"} ORDER BY s.updated_at DESC LIMIT 100`,
    )
  ).rows;
  return rows.map((row) => ({
    ...row,
    blockers: [...telegramBlockers(row.document, row.state.locale), ...telegramPhotoBlockers(row.document, row.assets, row.state.locale)],
  }));
};
