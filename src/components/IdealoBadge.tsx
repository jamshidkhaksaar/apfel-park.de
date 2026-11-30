'use client';

import { useEffect, useState } from 'react';

import { CONSENT_EVENT_NAME, readConsentMode } from '@/lib/consent';
import { siteInfo } from '@/lib/site';

/**
 * idealo's official shop badge ("Die Nr.1 im Preisvergleich").
 *
 * The badge is an SVG served by img.idealo.com, so loading it sends the
 * visitor's IP address to idealo. Like the Google reviews badge and Maps it
 * therefore waits for consent to external services; until then a plain link to
 * the idealo shop page is shown, which makes no request until it is clicked.
 */
type Props = {
  lang: 'de' | 'en';
  /** Rendered width in px; the badge keeps its 190 x 225 aspect ratio. */
  width?: number;
  className?: string;
};

const BADGE_WIDTH = 190;
const BADGE_HEIGHT = 225;

export default function IdealoBadge({ lang, width = 120, className = '' }: Props) {
  const [consented, setConsented] = useState(false);

  useEffect(() => {
    const sync = () => setConsented(readConsentMode() === 'external');
    sync();
    window.addEventListener(CONSENT_EVENT_NAME, sync);
    return () => window.removeEventListener(CONSENT_EVENT_NAME, sync);
  }, []);

  const label = lang === 'de'
    ? 'Apfel Park auf idealo – Die Nr.1 im Preisvergleich'
    : 'Apfel Park on idealo – Germany’s No.1 price comparison';

  return (
    <a
      href={siteInfo.idealo.shopUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      className={`inline-block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${className}`}
    >
      {consented ? (
        // A remote, self-updating SVG from idealo: next/image would only add a proxy hop.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={siteInfo.idealo.badgeImage}
          alt="idealo - Die Nr.1 im Preisvergleich"
          width={width}
          height={Math.round((width * BADGE_HEIGHT) / BADGE_WIDTH)}
          loading="lazy"
          decoding="async"
          className="h-auto"
        />
      ) : (
        <span className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-surface-strong px-3 py-2 text-sm font-semibold text-foreground transition hover:border-gold">
          <span className="rounded bg-[#0A3761] px-1.5 py-0.5 text-xs font-bold text-white">idealo</span>
          {lang === 'de' ? 'Apfel Park auf idealo' : 'Apfel Park on idealo'}
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5 text-muted">
            <path strokeLinecap="round" strokeLinejoin="round" d="M7 13 13 7m0 0H8m5 0v5" />
          </svg>
        </span>
      )}
    </a>
  );
}
