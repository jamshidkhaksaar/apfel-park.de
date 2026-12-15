'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

type SubmissionNotice = {
  id: string;
  title: string;
  displayName: string;
  submittedAt: string;
};

type ApprovalNotice = {
  id: string;
  requestNumber: number;
  status: string;
  aiVerdict: string;
  decidedByName: string | null;
  decisionNote: string | null;
  itemCount: number;
  firstTitle: string;
  updatedAt: string;
};

type ToastItem = {
  key: string;
  heading: string;
  body: string;
  href: string;
  cta: string;
  tone: 'gold' | 'green' | 'amber' | 'red';
};

const seenKey = 'telegram-draft-notifications-seen';

export default function TelegramSubmissionToasts({
  locale,
}: {
  locale: 'de' | 'en';
}) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const since = useRef('');

  useEffect(() => {
    try {
      since.current =
        window.localStorage.getItem(seenKey) ?? new Date().toISOString();
      window.localStorage.setItem(seenKey, since.current);
    } catch {
      since.current = new Date().toISOString();
    }
    let active = true;
    const poll = async () => {
      try {
        const response = await fetch(
          `/api/admin/telegram-products/notifications?since=${encodeURIComponent(since.current)}`,
          { cache: 'no-store' },
        );
        if (!response.ok) return;
        const payload = (await response.json()) as {
          items?: SubmissionNotice[];
          approvals?: ApprovalNotice[];
        };
        const freshSubmissions = Array.isArray(payload.items) ? payload.items : [];
        const freshApprovals = Array.isArray(payload.approvals) ? payload.approvals : [];
        if (!active || (!freshSubmissions.length && !freshApprovals.length)) return;

        const timestamps = [
          ...freshSubmissions.map((s) => s.submittedAt),
          ...freshApprovals.map((a) => a.updatedAt),
        ];
        since.current = timestamps.reduce(
          (latest, ts) => (ts > latest ? ts : latest),
          since.current,
        );
        try {
          window.localStorage.setItem(seenKey, since.current);
        } catch {
          // Best effort
        }

        const nextToasts: ToastItem[] = [
          ...freshApprovals.map((a): ToastItem => {
            const extra = a.itemCount > 1 ? ` (+${a.itemCount - 1})` : '';
            const summary = `${a.firstTitle || 'Artikel'}${extra}`;
            if (a.status === 'approved') {
              return {
                key: `apv:${a.id}:${a.status}:${a.updatedAt}`,
                heading:
                  locale === 'de'
                    ? `✅ Veröffentlicht von ${a.decidedByName || 'Safi'} (#${a.requestNumber})`
                    : `✅ Published by ${a.decidedByName || 'Safi'} (#${a.requestNumber})`,
                body: summary,
                href: '/admin/products?view=approvals',
                cta: locale === 'de' ? 'Freigaben anzeigen' : 'View approvals',
                tone: 'green',
              };
            }
            if (a.status === 'revision_requested') {
              return {
                key: `apv:${a.id}:${a.status}:${a.updatedAt}`,
                heading:
                  locale === 'de'
                    ? `✏️ Überarbeitung angefordert (#${a.requestNumber})`
                    : `✏️ Revision requested (#${a.requestNumber})`,
                body: a.decisionNote ? `${summary} · ${a.decisionNote}` : summary,
                href: '/admin/products?view=approvals',
                cta: locale === 'de' ? 'Details öffnen' : 'Open details',
                tone: 'amber',
              };
            }
            if (a.status === 'denied') {
              return {
                key: `apv:${a.id}:${a.status}:${a.updatedAt}`,
                heading:
                  locale === 'de'
                    ? `❌ Abgelehnt (#${a.requestNumber})`
                    : `❌ Denied (#${a.requestNumber})`,
                body: a.decisionNote ? `${summary} · ${a.decisionNote}` : summary,
                href: '/admin/products?view=approvals',
                cta: locale === 'de' ? 'Details öffnen' : 'Open details',
                tone: 'red',
              };
            }
            return {
              key: `apv:${a.id}:${a.status}:${a.updatedAt}`,
              heading:
                locale === 'de'
                  ? `⏳ Wartet auf Freigabe von Safi (#${a.requestNumber})`
                  : `⏳ Waiting for Safi approval (#${a.requestNumber})`,
              body: summary,
              href: '/admin/products?view=approvals',
              cta: locale === 'de' ? 'Freigaben öffnen' : 'Open approvals',
              tone: 'gold',
            };
          }),
          ...freshSubmissions.map((item): ToastItem => ({
            key: `sub:${item.id}`,
            heading:
              locale === 'de' ? '📥 Neuer Entwurf hinzugefügt' : '📥 New draft added',
            body: `${item.displayName}${item.title ? ` · ${item.title}` : ''}`,
            href: '/admin/products?view=intake',
            cta: locale === 'de' ? 'Zur Prüfung öffnen' : 'Open for review',
            tone: 'gold',
          })),
        ];

        setItems((current) =>
          [
            ...nextToasts.filter(
              (item) => !current.some((existing) => existing.key === item.key),
            ),
            ...current,
          ].slice(0, 5),
        );
      } catch {
        // Notifications are best-effort and never block the workspace.
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void poll();
    }, 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [locale]);

  if (!items.length) return null;

  const toneBorder = (tone: ToastItem['tone']) =>
    tone === 'green'
      ? 'border-emerald-400/50'
      : tone === 'amber'
        ? 'border-amber-400/50'
        : tone === 'red'
          ? 'border-red-400/50'
          : 'border-gold/40';

  return (
    <div
      className="fixed right-4 top-4 z-[80] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      {items.map((item) => (
        <div
          key={item.key}
          className={`rounded-2xl border ${toneBorder(item.tone)} bg-surface/95 p-4 shadow-xl backdrop-blur`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">{item.heading}</p>
              <p className="mt-1 break-words text-sm text-muted">{item.body}</p>
              <Link
                href={item.href}
                className="mt-2 inline-block text-xs text-gold underline"
              >
                {item.cta}
              </Link>
            </div>
            <button
              type="button"
              aria-label={locale === 'de' ? 'Meldung schließen' : 'Dismiss'}
              className="text-lg leading-none text-muted transition hover:text-foreground"
              onClick={() =>
                setItems((current) =>
                  current.filter((entry) => entry.key !== item.key),
                )
              }
            >
              ×
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
