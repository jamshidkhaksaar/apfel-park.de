'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import type {
  EligibleDraftProduct,
  PublishApprovalRequestRecord,
} from '@/lib/telegram-products/publish-approval';

const fmtPrice = (cents: number, locale: 'de' | 'en') =>
  new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-US', {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100);

const fmtDate = (iso: string, locale: 'de' | 'en') =>
  new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso));

const statusMeta = (status: string, locale: 'de' | 'en') => {
  if (status === 'approved') {
    return {
      label: locale === 'de' ? 'Veröffentlicht' : 'Published',
      tone: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (status === 'revision_requested') {
    return {
      label: locale === 'de' ? 'Überarbeitung angefordert' : 'Revision requested',
      tone: 'border-amber-400/40 bg-amber-500/15 text-amber-300',
    };
  }
  if (status === 'denied') {
    return {
      label: locale === 'de' ? 'Abgelehnt' : 'Denied',
      tone: 'border-red-400/40 bg-red-500/15 text-red-300',
    };
  }
  return {
    label: locale === 'de' ? 'Wartet auf Freigabe von Safi' : 'Waiting for Safi review',
    tone: 'border-gold/50 bg-gold/15 text-gold',
  };
};

const verdictBadge = (verdict: string, locale: 'de' | 'en') => {
  if (verdict === 'critical') {
    return {
      label: locale === 'de' ? '🚨 AI-Warnung' : '🚨 AI Critical',
      tone: 'border-red-400/40 bg-red-500/15 text-red-300',
    };
  }
  if (verdict === 'warnings') {
    return {
      label: locale === 'de' ? '⚠️ AI-Hinweis' : '⚠️ AI Warning',
      tone: 'border-amber-400/40 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    label: locale === 'de' ? '✅ AI-Check OK' : '✅ AI Check OK',
    tone: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
  };
};

export default function PublishApprovalsPanel({
  locale,
  initialRequests,
  initialDrafts,
}: {
  locale: 'de' | 'en';
  initialRequests: PublishApprovalRequestRecord[];
  initialDrafts: EligibleDraftProduct[];
}) {
  const de = locale === 'de';
  const [requests, setRequests] = useState<PublishApprovalRequestRecord[]>(initialRequests);
  const [drafts, setDrafts] = useState<EligibleDraftProduct[]>(initialDrafts);
  const [selected, setSelected] = useState<string[]>([]);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busy, startTransition] = useTransition();

  const selectableDrafts = drafts.filter((d) => !d.alreadyPending);
  const pendingRequests = requests.filter((r) => r.status === 'pending_approval');
  const decidedRequests = requests.filter((r) => r.status !== 'pending_approval');

  const refresh = async () => {
    const res = await fetch('/api/admin/publish-approvals', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as {
      requests?: PublishApprovalRequestRecord[];
      drafts?: EligibleDraftProduct[];
    };
    if (Array.isArray(data.requests)) setRequests(data.requests);
    if (Array.isArray(data.drafts)) setDrafts(data.drafts);
  };

  const submitBatch = (ids: string[]) => {
    if (!ids.length) return;
    setError('');
    setFeedback('');
    startTransition(async () => {
      try {
        const res = await fetch('/api/admin/publish-approvals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productIds: ids }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          requestNumber?: number;
          aiVerdict?: string;
        };
        if (!res.ok) {
          setError(data.error || (de ? 'Fehler beim Senden.' : 'Submission failed.'));
          return;
        }
        setSelected([]);
        setFeedback(
          de
            ? `⏳ Freigabeanfrage #${data.requestNumber ?? ''} mit ${ids.length} Artikel(n) an Safi & Jamshid gesendet.`
            : `⏳ Approval request #${data.requestNumber ?? ''} with ${ids.length} item(s) sent to Safi & Jamshid.`,
        );
        await refresh();
      } catch {
        setError(de ? 'Netzwerkfehler.' : 'Network error.');
      }
    });
  };

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? selectableDrafts.map((d) => d.id) : []);
  };

  return (
    <div className="space-y-6">
      {feedback ? (
        <div role="status" className="rounded-2xl border border-gold/40 bg-gold/10 px-4 py-3 text-sm font-medium text-gold">
          {feedback}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="rounded-2xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      ) : null}

      {/* 1. Batch submit drafts */}
      <section className="glass-panel rounded-2xl border border-border/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              {de ? 'Entwürfe gebündelt zur Freigabe senden' : 'Send drafts for approval'}
            </h2>
            <p className="mt-0.5 text-sm text-muted">
              {de
                ? 'Wähle mehrere Entwürfe aus und sende sie als eine kompakte Prüfliste an Safi & Jamshid (inkl. 4-Augen-KI-Prüfung).'
                : 'Select multiple drafts and send them in one compact review list to Safi & Jamshid (with 4-eyes AI check).'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || selected.length === 0}
              onClick={() => submitBatch(selected)}
              className="rounded-xl bg-gold px-4 py-2 text-sm font-semibold text-black transition hover:bg-gold-deep disabled:opacity-40"
            >
              {busy
                ? de
                  ? 'Prüfe & sende…'
                  : 'Checking & sending…'
                : de
                  ? `Ausgewählte zur Freigabe senden (${selected.length})`
                  : `Send selected for approval (${selected.length})`}
            </button>
            {selectableDrafts.length > 0 ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => submitBatch(selectableDrafts.map((d) => d.id))}
                className="rounded-xl border border-gold/40 px-4 py-2 text-sm font-semibold text-gold transition hover:bg-gold/10 disabled:opacity-40"
              >
                {de
                  ? `Alle Entwürfe senden (${selectableDrafts.length})`
                  : `Send all drafts (${selectableDrafts.length})`}
              </button>
            ) : null}
          </div>
        </div>

        {drafts.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            {de ? 'Aktuell keine inaktiven Entwürfe vorhanden.' : 'No inactive drafts right now.'}
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
              <thead className="border-b border-border/50 text-xs text-muted">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={de ? 'Alle Entwürfe auswählen' : 'Select all drafts'}
                      checked={
                        selectableDrafts.length > 0 &&
                        selected.length === selectableDrafts.length
                      }
                      onChange={(e) => toggleAll(e.target.checked)}
                    />
                  </th>
                  <th className="px-3 py-2 font-medium">{de ? 'Produkt' : 'Product'}</th>
                  <th className="px-3 py-2 font-medium">{de ? 'Variante' : 'Variant'}</th>
                  <th className="px-3 py-2 text-right font-medium">{de ? 'Preis' : 'Price'}</th>
                  <th className="px-3 py-2 text-right font-medium">{de ? 'Menge' : 'Qty'}</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {drafts.map((draft) => (
                  <tr key={draft.id} className="hover:bg-gold/[0.03]">
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        disabled={draft.alreadyPending || busy}
                        checked={selected.includes(draft.id)}
                        onChange={(e) =>
                          setSelected((prev) =>
                            e.target.checked
                              ? [...prev, draft.id]
                              : prev.filter((id) => id !== draft.id),
                          )
                        }
                      />
                    </td>
                    <td className="px-3 py-2.5 font-medium text-foreground">
                      <Link href={`/admin/products/${draft.id}`} className="hover:text-gold hover:underline">
                        {draft.title}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-muted">
                      {[draft.color, draft.storage, draft.condition].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                      {fmtPrice(Math.round(draft.price * 100), locale)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-muted">{draft.stock}</td>
                    <td className="px-3 py-2.5">
                      {draft.alreadyPending ? (
                        <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 text-xs font-semibold text-gold">
                          {de ? '⏳ Bereits eingereicht' : '⏳ Already pending'}
                        </span>
                      ) : (
                        <span className="text-xs text-muted">{de ? 'Entwurf' : 'Draft'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Pending approvals */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-foreground">
            {de ? `Offene Freigaben (${pendingRequests.length})` : `Pending approvals (${pendingRequests.length})`}
          </h2>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-lg border border-border/60 px-3 py-1.5 text-xs font-medium text-muted hover:border-gold/40 hover:text-gold"
          >
            {de ? 'Aktualisieren' : 'Refresh'}
          </button>
        </div>

        {pendingRequests.length === 0 ? (
          <div className="glass-panel rounded-2xl border border-border/60 p-6 text-sm text-muted">
            {de
              ? 'Aktuell warten keine Artikel auf Freigabe.'
              : 'No items are currently awaiting approval.'}
          </div>
        ) : (
          pendingRequests.map((req) => {
            const st = statusMeta(req.status, locale);
            const ai = verdictBadge(req.aiVerdict, locale);
            return (
              <article key={req.id} className="glass-panel rounded-2xl border border-gold/30 p-5">
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-bold text-foreground">#{req.requestNumber}</span>
                    <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${st.tone}`}>
                      {st.label}
                    </span>
                    <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${ai.tone}`}>
                      {ai.label}
                    </span>
                  </div>
                  <span className="text-xs text-muted">
                    {req.submittedByEmail || 'Admin'} · {fmtDate(req.createdAt, locale)}
                  </span>
                </header>

                <div className="mt-3 space-y-2">
                  {req.items.map((item) => (
                    <div
                      key={item.id ?? item.productId}
                      className="rounded-xl border border-border/50 bg-background/40 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Link
                          href={`/admin/products/${item.productId}`}
                          className="font-semibold text-foreground hover:text-gold hover:underline"
                        >
                          {item.title}
                        </Link>
                        <span className="text-sm font-semibold tabular-nums text-foreground">
                          {[item.color, item.storage, `${item.qty}×`, fmtPrice(item.priceCents, locale)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                      {item.aiIssues.length > 0 ? (
                        <ul className="mt-2 space-y-1 text-xs">
                          {item.aiIssues.map((issue, idx) => (
                            <li
                              key={idx}
                              className={
                                issue.severity === 'critical' ? 'font-medium text-red-300' : 'text-amber-300'
                              }
                            >
                              {issue.severity === 'critical' ? '❗ ' : '• '}
                              {issue.messageDe}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {item.aiAutoFilled.length > 0 ? (
                        <p className="mt-1.5 text-xs text-emerald-300">
                          ✨ {de ? 'AI ergänzt (optionale Felder):' : 'AI auto-filled (optional fields):'}{' '}
                          {item.aiAutoFilled.join(', ')}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </article>
            );
          })
        )}
      </section>

      {/* 3. Recent decisions */}
      {decidedRequests.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-foreground">
            {de ? 'Letzte Entscheidungen' : 'Recent decisions'}
          </h2>
          <div className="space-y-2">
            {decidedRequests.slice(0, 15).map((req) => {
              const st = statusMeta(req.status, locale);
              return (
                <div
                  key={req.id}
                  className="glass-panel flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border/50 px-4 py-3 text-sm"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-foreground">#{req.requestNumber}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${st.tone}`}>
                        {st.label}
                      </span>
                      {req.decidedByName ? (
                        <span className="text-xs text-muted">
                          {de ? 'von' : 'by'} {req.decidedByName}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted">
                      {req.items
                        .map((i) =>
                          [i.title, i.color, `${i.qty}×`, fmtPrice(i.priceCents, locale)]
                            .filter(Boolean)
                            .join(' · '),
                        )
                        .join(' | ')}
                    </p>
                    {req.decisionNote ? (
                      <p className="text-xs text-amber-200">💬 {req.decisionNote}</p>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-xs text-muted">
                    {req.decidedAt ? fmtDate(req.decidedAt, locale) : fmtDate(req.updatedAt, locale)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
