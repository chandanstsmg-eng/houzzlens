import { useEffect, useState, type FormEvent } from 'react';
import { PageHead, toast } from '../ui.tsx';
import { rs } from '../format.ts';
import { PLANS, PLAN_LABEL, FEATURES, ALL_FEATURES, type Plan } from '../../../shared/plans.ts';
import { usePlans, papi, refresh } from './papi.ts';
import { Section, toPaise } from './bits.tsx';

type Form = { prices: Record<Plan, string>; limits: Record<Plan, { counters: string; staff: string }>; graceDays: string; supportPhone: string; supportEmail: string };

export function Plans() {
  const q = usePlans();
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    if (q.data && !f) setF({
      prices: { standard: rs(q.data.prices.standard), pro: rs(q.data.prices.pro) },
      limits: { standard: { counters: String(q.data.limits.standard.counters), staff: String(q.data.limits.standard.staff) }, pro: { counters: String(q.data.limits.pro.counters), staff: String(q.data.limits.pro.staff) } },
      graceDays: String(q.data.graceDays), supportPhone: q.data.supportPhone, supportEmail: q.data.supportEmail,
    });
  }, [q.data, f]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!f) return; setErr('');
    const n = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : NaN);
    const prices = { standard: toPaise(f.prices.standard), pro: toPaise(f.prices.pro) };
    if (prices.standard === null || prices.pro === null) return setErr('Prices are in rupees, like 499.');
    const limits = Object.fromEntries(PLANS.map((p) => [p, { counters: n(f.limits[p].counters), staff: n(f.limits[p].staff) }])) as Record<Plan, { counters: number; staff: number }>;
    if (PLANS.some((p) => Number.isNaN(limits[p].counters) || Number.isNaN(limits[p].staff))) return setErr('Limits are whole numbers; 0 means no limit.');
    const graceDays = n(f.graceDays);
    if (Number.isNaN(graceDays)) return setErr('Grace days is a whole number.');
    setBusy(true);
    try {
      await papi('PUT', '/api/platform/plans', { prices, limits, graceDays, supportPhone: f.supportPhone, supportEmail: f.supportEmail });
      refresh('p-plans', 'p-overview', 'p-companies', 'p-company'); toast('Plans saved');
    } catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };
  const setP = (p: Plan, v: string) => setF((o) => o && { ...o, prices: { ...o.prices, [p]: v } });
  const setL = (p: Plan, k: 'counters' | 'staff', v: string) => setF((o) => o && { ...o, limits: { ...o.limits, [p]: { ...o.limits[p], [k]: v } } });
  return <>
    <PageHead title="Plans" sub="Editions: what each plan includes, its price and its limits. A company can have its own price and limits on its page." />
    <div className="pbody">
      {q.isError && <div className="err-box">{q.error.message}</div>}
      {f && <form onSubmit={submit} className="stack">
        <div className="pplans">
          {PLANS.map((p) => (
            <section key={p} className="panel psec">
              <header><h2>{PLAN_LABEL[p]}</h2></header>
              <div className="pad stack">
                <div className="row">
                  <label className="fld"><span>Monthly price, ₹</span><input className="inp" inputMode="decimal" value={f.prices[p]} onChange={(e) => setP(p, e.target.value)} /></label>
                  <label className="fld"><span>Counters (0: no limit)</span><input className="inp" inputMode="numeric" value={f.limits[p].counters} onChange={(e) => setL(p, 'counters', e.target.value)} /></label>
                  <label className="fld"><span>Staff (0: no limit)</span><input className="inp" inputMode="numeric" value={f.limits[p].staff} onChange={(e) => setL(p, 'staff', e.target.value)} /></label>
                </div>
                <ul className="pfeat">
                  <li className="on">Billing, GST bills, returns and exchange, stock, suppliers, prices, expenses, reports, staff and counters</li>
                  {ALL_FEATURES.map((k) => <li key={k} className={p === 'pro' ? 'on' : 'off'}><b>{FEATURES[k].label}</b><span className="small muted"> {FEATURES[k].text}</span></li>)}
                </ul>
              </div>
            </section>
          ))}
        </div>
        <Section title="Renewal and support" sub="After the renewal date a company keeps full access for the grace period, then becomes read-only until it is renewed.">
          <div className="row">
            <label className="fld"><span>Grace period, days</span><input className="inp" inputMode="numeric" value={f.graceDays} onChange={(e) => setF({ ...f, graceDays: e.target.value })} /></label>
            <label className="fld"><span>Support phone (shown to paused shops)</span><input className="inp" maxLength={20} value={f.supportPhone} onChange={(e) => setF({ ...f, supportPhone: e.target.value })} /></label>
            <label className="fld"><span>Support e-mail</span><input className="inp" type="email" maxLength={200} value={f.supportEmail} onChange={(e) => setF({ ...f, supportEmail: e.target.value })} /></label>
          </div>
        </Section>
        {err && <div className="form-err" role="alert">{err}</div>}
        <div><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save plans'}</button></div>
      </form>}
    </div>
  </>;
}
