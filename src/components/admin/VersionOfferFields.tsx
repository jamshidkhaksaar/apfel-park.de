'use client';
import { phoneEditorText } from '@/lib/smartphone-editor/i18n';
import type { PhoneEntry } from '@/lib/smartphone-editor/model';
import { offerEditorText } from '@/lib/i18n';
import type { OfferPresets } from '@/lib/product-offer-options';
import { localizedText } from '@/lib/product-experience';
import { BufferedDecimalInput, BufferedIntInput } from './BufferedNumericInputs';
import OfferGiftFields from './OfferGiftFields';

const inputClass = 'mt-1 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-foreground';

export default function VersionOfferFields({
  locale,
  entry: e,
  onChange,
  presets,
  chargerIncluded,
  category,
  siblingPrices,
}: {
  locale: 'de' | 'en';
  entry: PhoneEntry;
  onChange: (patch: Partial<PhoneEntry>) => void;
  presets: OfferPresets;
  chargerIncluded?: boolean | null;
  category?: string;
  siblingPrices?: number[];
}) {
  const t = phoneEditorText[locale];
  const copy = offerEditorText[locale];
  const isDeviceCategory = !category || ['smartphones', 'tablets', 'laptops', 'consoles'].includes(category);
  const peerMedian = (() => {
    const valid = (siblingPrices ?? []).filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
    if (!valid.length) return null;
    return valid[Math.floor(valid.length / 2)];
  })();
  const priceWarning = (() => {
    if (!(e.price > 0)) return null;
    if (isDeviceCategory && e.price < 50) {
      return locale === 'de'
        ? `Achtung: ${e.price.toFixed(2)} € wirkt ungewöhnlich niedrig für dieses Gerät. Bitte Preis prüfen.`
        : `Warning: €${e.price.toFixed(2)} looks unusually low for this device. Please double-check the price.`;
    }
    if (peerMedian && Math.abs(e.price - peerMedian) / peerMedian > 0.15) {
      return locale === 'de'
        ? `Hinweis: Preis (${e.price} €) weicht stark von anderen Varianten (${peerMedian} €) ab — bitte Tippfehler prüfen.`
        : `Notice: Price (€${e.price}) differs significantly from sibling variants (€${peerMedian}) — please verify.`;
    }
    return null;
  })();

  return <>
    <div className="mt-4 grid gap-4 sm:grid-cols-3">
      <label className="block text-sm" htmlFor={`${e.id}-price`}>
        {t.price}
        <BufferedDecimalInput
          id={`${e.id}-price`}
          locale={locale}
          fixedDecimals={false}
          min={0}
          max={100000}
          className={inputClass}
          value={e.price}
          onChange={(price) => onChange({ price })}
        />
        {priceWarning ? (
          <span role="alert" className="mt-1.5 block rounded-lg border border-amber-400/50 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-200">
            ⚠️ {priceWarning}
          </span>
        ) : null}
      </label>
      <label className="block text-sm" htmlFor={`${e.id}-stock`}>
        {t.stock}
        <BufferedIntInput
          id={`${e.id}-stock`}
          min={0}
          max={9999}
          className={inputClass}
          value={e.stock}
          onChange={(stock) => onChange({ stock })}
        />
      </label>
      <label className="block text-sm" htmlFor={`${e.id}-sku`}>
        {t.sku}
        <input
          id={`${e.id}-sku`}
          className={inputClass}
          type="text"
          value={e.sku}
          onChange={(event) => onChange({ sku: event.target.value })}
        />
      </label>
      <label className="block text-sm">{copy.comparePriceOptional}<input className={inputClass} type="number" min="0" step="0.01" value={e.details.compareAtPrice ?? ''} onChange={event => onChange({ details: { ...e.details, compareAtPrice: event.target.value ? Number(event.target.value) : null } })} /><span className="mt-1 block text-xs text-muted">{copy.comparePriceHint}</span></label>
      <div className="sm:col-span-2"><div className="grid grid-cols-2 gap-3">{(['batteryHealth', 'batteryHealthMax'] as const).map(key => <label className="block text-sm" key={key}>{key === 'batteryHealth' ? copy.batteryFrom : copy.batteryTo}<input className={inputClass} type="number" min="1" max="100" step="1" value={e[key] ?? ''} onChange={event => onChange({ [key]: event.target.value ? Number(event.target.value) : null })}/></label>)}</div><p className="mt-2 text-xs text-muted">{copy.batteryHint}</p></div>
      <label className="block text-sm sm:col-span-3">{copy.notePreset}<select aria-label={copy.notePreset} className={inputClass} value={e.conditionNotePresetId ?? ''} onChange={event => { const preset = presets.conditionNotes.find(item => item.id === event.target.value); if (preset) onChange({ conditionNote: localizedText(preset.text, locale), conditionNotePresetId: preset.id }); }}><option value="">{copy.choose}</option>{presets.conditionNotes.filter(item => item.condition === e.condition).map(item => <option key={item.id} value={item.id}>{localizedText(item.label, locale)}</option>)}</select></label>
      {(['conditionNote', 'defects', 'accessories'] as const).map(key => <label key={key} htmlFor={`${e.id}-${key}`} className="block text-sm">{t[key]}<textarea aria-label={t[key]} id={`${e.id}-${key}`} className={inputClass} value={e[key]} onChange={event => onChange({ [key]: event.target.value })} /></label>)}
      {e.condition !== 'new' ? <label className="flex items-center gap-3 text-sm sm:col-span-3"><input type="checkbox" checked={e.hasRealProductPhotos} onChange={event => onChange({ hasRealProductPhotos: event.target.checked })} />{t.hasRealProductPhotos}</label> : null}
    </div>
    <OfferGiftFields locale={locale} entry={e} presets={presets} chargerIncluded={chargerIncluded} onChange={onChange}/>
  </>;
}
