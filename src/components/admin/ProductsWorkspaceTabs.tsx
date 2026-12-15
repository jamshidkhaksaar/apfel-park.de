import Link from "next/link";
import type { ReactNode } from "react";

import { adminDictionary } from "@/lib/admin-i18n";
import { type ProductIntakeWorkspaceView } from "@/lib/product-intake/workspace-constants";

export default function ProductsWorkspaceTabs({
  locale,
  view,
  query,
  canManage = true,
  pendingApprovalsCount = 0,
  children,
}: {
  locale: "de" | "en";
  view: ProductIntakeWorkspaceView;
  query: string;
  canManage?: boolean;
  pendingApprovalsCount?: number;
  children: ReactNode;
}) {
  const copy = adminDictionary[locale].productsWorkspace;
  const hrefFor = (next: ProductIntakeWorkspaceView) => {
    const params = new URLSearchParams(query);
    if (next === "catalog") params.delete("view");
    else params.set("view", next);
    const encoded = params.toString();
    return encoded ? `/admin/products?${encoded}` : "/admin/products";
  };
  const tabs: Array<{ id: ProductIntakeWorkspaceView; label: string; badge?: number }> = [
    { id: "catalog", label: copy.catalogTab },
    ...(canManage
      ? [
          {
            id: "approvals" as const,
            label: copy.approvalsTab,
            badge: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
          },
          { id: "intake" as const, label: copy.intakeTab },
          { id: "history" as const, label: copy.historyTab },
        ]
      : []),
  ];
  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-4">
      <nav aria-label={copy.tabsLabel} className="flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <Link
            key={tab.id}
            href={hrefFor(tab.id)}
            prefetch={false}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              view === tab.id
                ? "bg-gold text-black"
                : "border border-border/60 text-muted hover:border-gold/40 hover:text-gold"
            }`}
          >
            <span>{tab.label}</span>
            {tab.badge ? (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                  view === tab.id ? "bg-black/20 text-black" : "bg-amber-500/20 text-amber-300"
                }`}
              >
                {tab.badge}
              </span>
            ) : null}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
