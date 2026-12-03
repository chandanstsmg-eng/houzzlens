/* What the shop's plan allows, as the server said in /api/bootstrap. The server enforces every limit;
   this only decides what to show. */
import type { ReactNode } from 'react';
import { useBoot } from './api.ts';
import { FEATURES, PLAN_LABEL, type Feature } from '../../shared/plans.ts';
import type { CompanyInfo } from '../../shared/plans.ts';

export const useCompany = (): CompanyInfo | null => useBoot().data?.company ?? null;

/** True when this shop has the feature. A shop not on the platform has everything. */
export function useFeature(f: Feature) {
  const c = useCompany();
  return !c || c.features.includes(f);
}

/** Shows a Pro page, or what it would do and how to get it. */
export function ProGate({ feature, children }: { feature: Feature; children: ReactNode }) {
  const ok = useFeature(feature);
  if (ok) return <>{children}</>;
  const f = FEATURES[feature];
  return (
    <div className="pro-gate fadein">
      <span className="pro-tag big">Pro</span>
      <h1>{f.label}</h1>
      <p className="muted">{f.text}</p>
      <p>This is part of the HouzzLens Pro plan. Ask whoever set up HouzzLens for your shop to move it to Pro; everything you have now stays as it is.</p>
      <ul className="pro-list">{Object.entries(FEATURES).map(([k, v]) => <li key={k}><b>{v.label}</b> <span className="muted">{v.text}</span></li>)}</ul>
    </div>
  );
}

/** Renewal reminders and the read-only notice, at the top of every page. */
export function PlanBanner({ owner }: { owner: boolean }) {
  const c = useCompany();
  if (!c || c.daysLeft === null) return null;
  if (c.readOnly) return <div className="banner bad plan-banner" role="status">The HouzzLens subscription ended on {c.renewsAt}. You can look at everything, but new bills and changes are blocked until it is renewed.</div>;
  if (c.daysLeft < 0) return <div className="banner warn plan-banner" role="status">The HouzzLens subscription ended on {c.renewsAt}. Renew soon: the shop turns read-only after a few days.</div>;
  if (owner && c.daysLeft <= 7) return <div className="banner info plan-banner" role="status">{c.status === 'trial' ? 'Your trial' : `Your ${PLAN_LABEL[c.plan]} plan`} {c.daysLeft === 0 ? 'ends today' : `renews in ${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'}`} ({c.renewsAt}).</div>;
  return null;
}
