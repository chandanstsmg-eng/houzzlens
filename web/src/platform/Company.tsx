import { useState, type FormEvent } from 'react';
import { PageHead, Confirm, Modal, DlgHead, Empty, navigate, download, toast, toastErr } from '../ui.tsx';
import { fmt, fmt0, fmtDY, today } from '../format.ts';
import { PLANS, PLAN_LABEL, type Plan } from '../../../shared/plans.ts';
import { CYCLES, CYCLE_LABEL, CYCLE_MONTHS, PAY_MODES, PAY_MODE_LABEL, addMonths, type Cycle, type CompanyDetail, type PayMode } from '../../../shared/platform-api.ts';
import { useCompany, papi, refresh } from './papi.ts';
import { StatusPill, PlanPill, Renewal, Secret, Section, ago, when, actionLabel, detailText, toPaise, useForm, copyText } from './bits.tsx';

type Tab = 'usage' | 'details' | 'subscription' | 'access' | 'payments' | 'activity';
const TABS: [Tab, string][] = [['usage', 'Usage'], ['subscription', 'Subscription'], ['payments', 'Payments'], ['access', 'Owner access'], ['details', 'Details'], ['activity', 'Activity']];

const changed = () => refresh('p-company', 'p-companies', 'p-overview', 'p-payments', 'p-audit');

export function CompanyPage({ id }: { id: string }) {
  const q = useCompany(id);
  const [tab, setTab] = useState<Tab>('usage');
  const c = q.data;
  if (!c) return <div className="pbody" style={{ paddingTop: 24 }}>{q.isError ? <div className="err-box">{q.error.message}</div> : <div className="empty"><span className="spin" /></div>}</div>;
  return <>
    <PageHead title={<>{c.name} <StatusPill s={c.display} /> <PlanPill p={c.plan} /></>}
      sub={<>Shop link <span className="code">{location.origin}/s/{c.code}</span> <button className="linkbtn" type="button" onClick={() => copyText(`${location.origin}/s/${c.code}`, 'Shop link copied')}>Copy</button> · Shop code <span className="code">{c.code}</span>{c.city && ` · ${c.city}`}{c.legacy && ' · the shop that ran here before the platform'}</>}>
      <button className="btn" type="button" onClick={() => navigate('/platform/companies')}>All companies</button>
      <button className="btn" type="button" onClick={() => download(`/api/platform/companies/${c.id}/backup`)}>Download backup</button>
    </PageHead>
    <div className="pbody">
      {c.display === 'suspended' && <div className="banner bad pban"><span>Suspended{c.suspendedReason ? `: ${c.suspendedReason}` : ''}. The shop cannot be used until it is reactivated.</span></div>}
      {c.display === 'cancelled' && <div className="banner bad pban"><span>Cancelled{c.suspendedReason ? `: ${c.suspendedReason}` : ''}. The data is kept; reactivate to open it again.</span></div>}
      {c.display === 'readonly' && <div className="banner bad pban"><span>Read-only: the renewal date {fmtDY(c.renewsAt)} and the grace period have passed. Record a payment to open it again.</span></div>}
      {c.display === 'grace' && <div className="banner warn pban"><span>Past the renewal date ({fmtDY(c.renewsAt)}), still full access during the grace period.</span></div>}
      <div className="tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'usage' && <UsageTab c={c} />}
      {tab === 'details' && <DetailsTab c={c} />}
      {tab === 'subscription' && <SubscriptionTab c={c} />}
      {tab === 'access' && <AccessTab c={c} />}
      {tab === 'payments' && <PaymentsTab c={c} />}
      {tab === 'activity' && <ActivityTab c={c} />}
    </div>
  </>;
}

function UsageTab({ c }: { c: CompanyDetail }) {
  const u = c.usage;
  const lim = (n: number) => (n > 0 ? `of ${n}` : 'no limit');
  return <>
    {!u ? <div className="banner warn"><span>The shop’s data could not be opened.</span></div> : <div className="stat-grid">
      <div className="tile"><span className="lab">Bills, last 30 days</span><span className="val">{u.bills30.toLocaleString('en-IN')}</span><span className="dl">{u.billsAll.toLocaleString('en-IN')} in all</span></div>
      <div className="tile"><span className="lab">Sales, last 30 days</span><span className="val">{fmt0(u.sales30)}</span><span className="dl">Last bill {ago(u.lastBill)}</span></div>
      <div className="tile"><span className="lab">Counters</span><span className="val">{u.counters}</span><span className="dl">{lim(c.info.limits.counters)} · last seen {ago(u.lastSeen)}</span></div>
      <div className="tile"><span className="lab">Staff</span><span className="val">{u.staff}</span><span className="dl">{lim(c.info.limits.staff)} · {u.products.toLocaleString('en-IN')} products · {(u.dbBytes / 1048576).toFixed(1)} MB</span></div>
    </div>}
    <Section title="Subscription">
      <dl className="pdl">
        <dt>Plan</dt><dd>{PLAN_LABEL[c.plan]} · {CYCLE_LABEL[c.cycle]} · {fmt(c.monthly)} a month{c.price >= 0 ? ' (custom price)' : ''}</dd>
        <dt>Renewal</dt><dd><Renewal renewsAt={c.renewsAt} daysLeft={c.info.daysLeft} /></dd>
        <dt>Owner</dt><dd>{c.owner?.name ?? '—'}</dd>
        <dt>Contact</dt><dd>{[c.contactName, c.contactPhone, c.contactEmail].filter(Boolean).join(' · ') || '—'}</dd>
        <dt>Customer since</dt><dd>{when(c.createdAt)}</dd>
      </dl>
    </Section>
  </>;
}

function DetailsTab({ c }: { c: CompanyDetail }) {
  const { f, set } = useForm({ name: c.name, legalName: c.legalName, contactName: c.contactName, contactEmail: c.contactEmail, contactPhone: c.contactPhone, city: c.city, state: c.state, gstin: c.gstin, notes: c.notes });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await papi('PATCH', `/api/platform/companies/${c.id}`, f); changed(); toast('Details saved'); }
    catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}><Section title="Company details" sub="The shop code cannot be changed: it is how the shop signs in.">
      <div className="stack">
        <div className="row">
          <label className="fld" style={{ flex: '2 1 240px' }}><span>Name</span><input className="inp" required maxLength={60} value={f.name} onChange={(e) => set('name')(e.target.value)} /></label>
          <label className="fld"><span>Shop code</span><input className="inp code" value={c.code} disabled /></label>
        </div>
        <div className="row">
          <label className="fld"><span>Legal name</span><input className="inp" maxLength={100} value={f.legalName} onChange={(e) => set('legalName')(e.target.value)} /></label>
          <label className="fld"><span>GSTIN</span><input className="inp" maxLength={15} value={f.gstin} onChange={(e) => set('gstin')(e.target.value.toUpperCase())} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>Contact person</span><input className="inp" maxLength={60} value={f.contactName} onChange={(e) => set('contactName')(e.target.value)} /></label>
          <label className="fld"><span>Phone</span><input className="inp" maxLength={20} value={f.contactPhone} onChange={(e) => set('contactPhone')(e.target.value)} /></label>
          <label className="fld"><span>E-mail</span><input className="inp" type="email" maxLength={200} value={f.contactEmail} onChange={(e) => set('contactEmail')(e.target.value)} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>City</span><input className="inp" maxLength={60} value={f.city} onChange={(e) => set('city')(e.target.value)} /></label>
          <label className="fld"><span>State</span><input className="inp" maxLength={60} value={f.state} onChange={(e) => set('state')(e.target.value)} /></label>
        </div>
        <label className="fld"><span>Notes (only the platform sees these)</span><textarea className="inp" rows={3} maxLength={1000} value={f.notes} onChange={(e) => set('notes')(e.target.value)} /></label>
        {err && <div className="form-err" role="alert">{err}</div>}
        <div><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save details'}</button></div>
      </div>
    </Section></form>
  );
}

function SubscriptionTab({ c }: { c: CompanyDetail }) {
  const { f, set } = useForm({
    plan: c.plan, cycle: c.cycle, renewsAt: c.renewsAt, price: c.price >= 0 ? String(c.price / 100) : '',
    maxCounters: c.maxCounters >= 0 ? String(c.maxCounters) : '', maxStaff: c.maxStaff >= 0 ? String(c.maxStaff) : '', status: c.status,
  });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [dlg, setDlg] = useState<'suspend' | 'cancel' | 'reactivate' | null>(null);
  const [reason, setReason] = useState('');
  const live = c.status === 'trial' || c.status === 'active';
  const lim = (s: string) => (s.trim() === '' ? -1 : /^\d+$/.test(s.trim()) ? Number(s) : NaN);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    const price = f.price.trim() ? toPaise(f.price) : -1;
    if (price === null) return setErr('Enter the monthly price in rupees, or leave it empty for the plan price.');
    const maxCounters = lim(f.maxCounters), maxStaff = lim(f.maxStaff);
    if (Number.isNaN(maxCounters) || Number.isNaN(maxStaff)) return setErr('Limits are whole numbers (0 for no limit), or empty for the plan limit.');
    setBusy(true);
    try {
      await papi('PUT', `/api/platform/companies/${c.id}/subscription`, { plan: f.plan, cycle: f.cycle, renewsAt: f.renewsAt, price, maxCounters, maxStaff, status: live ? f.status : undefined });
      changed(); toast('Subscription saved');
    } catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };
  const act = async (what: 'suspend' | 'cancel' | 'reactivate') => {
    await papi('POST', `/api/platform/companies/${c.id}/${what}`, what === 'reactivate' ? {} : { reason: reason.trim() });
    changed();
    toast(what === 'suspend' ? 'Company suspended' : what === 'cancel' ? 'Company cancelled' : 'Company reactivated');
  };
  return <>
    <form onSubmit={submit}><Section title="Plan and renewal" sub="Changes reach the shop’s screens straight away.">
      <div className="stack">
        <div className="row">
          <label className="fld"><span>Plan</span><select className="inp" value={f.plan} onChange={(e) => set('plan')(e.target.value as Plan)}>{PLANS.map((p) => <option key={p} value={p}>{PLAN_LABEL[p]}</option>)}</select></label>
          {live && <label className="fld"><span>Status</span><select className="inp" value={f.status} onChange={(e) => set('status')(e.target.value as 'trial' | 'active')}><option value="trial">Trial</option><option value="active">Active (paying)</option></select></label>}
          <label className="fld"><span>Renews on (empty: no end date)</span><input className="inp" type="date" value={f.renewsAt} onChange={(e) => set('renewsAt')(e.target.value)} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>Billing cycle</span><select className="inp" value={f.cycle} onChange={(e) => set('cycle')(e.target.value as Cycle)}>{CYCLES.map((x) => <option key={x} value={x}>{CYCLE_LABEL[x]}</option>)}</select></label>
          <label className="fld"><span>Monthly price, ₹ (empty: plan price)</span><input className="inp" inputMode="decimal" value={f.price} onChange={(e) => set('price')(e.target.value)} /></label>
          <label className="fld"><span>Max counters (empty: plan, 0: no limit)</span><input className="inp" inputMode="numeric" value={f.maxCounters} onChange={(e) => set('maxCounters')(e.target.value)} /></label>
          <label className="fld"><span>Max staff (empty: plan, 0: no limit)</span><input className="inp" inputMode="numeric" value={f.maxStaff} onChange={(e) => set('maxStaff')(e.target.value)} /></label>
        </div>
        <div className="note">Now allowed: {c.info.limits.counters || 'any number of'} counters, {c.info.limits.staff || 'any number of'} staff.</div>
        {err && <div className="form-err" role="alert">{err}</div>}
        <div><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save subscription'}</button></div>
      </div>
    </Section></form>
    <Section title="Access" sub="Suspending stops the shop at once; its data stays as it is.">
      <div className="pacts">
        {c.status === 'suspended' || c.status === 'cancelled'
          ? <button className="btn pri" type="button" onClick={() => setDlg('reactivate')}>Reactivate</button>
          : <button className="btn danger" type="button" onClick={() => { setReason(''); setDlg('suspend'); }}>Suspend</button>}
        {c.status !== 'cancelled' && <button className="btn danger" type="button" onClick={() => { setReason(''); setDlg('cancel'); }}>Cancel company</button>}
      </div>
    </Section>
    {dlg === 'reactivate' && <Confirm title={`Reactivate ${c.name}?`} text="The shop can be used again straight away. Check the renewal date afterwards." yes="Reactivate" onYes={() => act('reactivate')} onClose={() => setDlg(null)} />}
    {(dlg === 'suspend' || dlg === 'cancel') && (
      <ReasonDlg title={dlg === 'suspend' ? `Suspend ${c.name}?` : `Cancel ${c.name}?`} yes={dlg === 'suspend' ? 'Suspend' : 'Cancel company'} required={dlg === 'suspend'}
        text={dlg === 'suspend' ? 'Everyone at the shop is stopped at once and sees this reason with the support contact.' : 'The shop is closed and its code stops working. The data is kept, and the company can be reactivated later.'}
        reason={reason} setReason={setReason} onYes={() => act(dlg)} onClose={() => setDlg(null)} />
    )}
  </>;
}

function ReasonDlg({ title, text, yes, required, reason, setReason, onYes, onClose }: { title: string; text: string; yes: string; required: boolean; reason: string; setReason: (s: string) => void; onYes: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true);
    try { await onYes(); onClose(); } catch (x) { toastErr(x); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={title}>
      <form className="dlg" onSubmit={submit}>
        <DlgHead title={title} onClose={onClose} />
        <div className="body"><p style={{ margin: 0 }}>{text}</p>
          <label className="fld"><span>Reason {required ? '(the shop sees this)' : '(optional)'}</span><input className="inp" required={required} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="for example Payment pending since March" /></label>
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Back</button><button className="btn danger" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : yes}</button></footer>
      </form>
    </Modal>
  );
}

function AccessTab({ c }: { c: CompanyDetail }) {
  const [dlg, setDlg] = useState<'pw' | 'pin' | null>(null);
  const [signOut, setSignOut] = useState(false);
  const [shown, setShown] = useState<{ label: string; value: string } | null>(null);
  const resetPw = async () => {
    const r = await papi<{ password: string }>('POST', `/api/platform/companies/${c.id}/owner-password`, { signOutCounters: signOut });
    setShown({ label: 'New owner password', value: r.password }); changed();
  };
  const resetPin = async () => {
    const r = await papi<{ pin: string; owner: string }>('POST', `/api/platform/companies/${c.id}/owner-pin`, {});
    setShown({ label: `New PIN for ${r.owner}`, value: r.pin }); changed();
  };
  return <>
    <Section title="Owner access" sub={`Owner: ${c.owner?.name ?? 'unknown'}. Use these when the owner has forgotten their password or PIN.`}>
      <div className="stack">
        {shown && <div className="banner warn" style={{ display: 'block' }}><Secret label={shown.label} value={shown.value} /><div className="small" style={{ marginTop: 6 }}>Shown only now. Give it to the owner and ask them to change it from Shop details.</div></div>}
        <div className="pacts">
          <button className="btn" type="button" onClick={() => { setSignOut(false); setDlg('pw'); }}>Reset owner password</button>
          <button className="btn" type="button" onClick={() => setDlg('pin')}>Reset owner PIN</button>
        </div>
        <div className="note">The owner password connects new counters. The PIN unlocks a counter each day. Neither can be seen here, only replaced.</div>
      </div>
    </Section>
    {dlg === 'pw' && <Confirm title="Reset the owner password?" yes="Make a new password" onYes={resetPw} onClose={() => setDlg(null)}
      text={<>A new password is made and shown once. The old one stops working.
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}><input type="checkbox" checked={signOut} onChange={(e) => setSignOut(e.target.checked)} /><span>Also disconnect every counter (if the old password may have leaked)</span></label></>} />}
    {dlg === 'pin' && <Confirm title="Reset the owner PIN?" yes="Make a new PIN" onYes={resetPin} onClose={() => setDlg(null)} text="A new 4-digit PIN is made and shown once. It also clears a PIN lockout." />}
  </>;
}

function PaymentsTab({ c }: { c: CompanyDetail }) {
  const [open, setOpen] = useState(false);
  const total = c.payments.reduce((s, p) => s + p.amount, 0);
  return <>
    <Section title="Payments" sub={c.payments.length ? `${c.payments.length} payments, ${fmt0(total)} in all` : undefined}
      actions={<button className="btn pri sm" type="button" onClick={() => setOpen(true)}>Record payment</button>}>
      {c.payments.length ? <div className="tw"><table className="t">
        <thead><tr><th>Date</th><th className="r">Amount</th><th>Mode</th><th>Reference</th><th>Renewed to</th><th>Recorded by</th></tr></thead>
        <tbody>{c.payments.map((p) => <tr key={p.id}><td>{fmtDY(p.day)}</td><td className="r"><b>{fmt(p.amount)}</b></td><td>{PAY_MODE_LABEL[p.mode] ?? p.mode}</td><td>{p.ref}{p.note && <span className="sub">{p.note}</span>}</td><td>{p.periodTo ? fmtDY(p.periodTo) : '—'}</td><td className="small muted">{p.adminEmail}</td></tr>)}</tbody>
      </table></div> : <Empty>No payments recorded yet.</Empty>}
    </Section>
    {open && <PaymentDlg c={c} onClose={() => setOpen(false)} />}
  </>;
}

export function PaymentDlg({ c, onClose }: { c: Pick<CompanyDetail, 'id' | 'name' | 'renewsAt' | 'cycle' | 'monthly'>; onClose: () => void }) {
  const months = CYCLE_MONTHS[c.cycle] ?? 1;
  const nextDate = addMonths(c.renewsAt || today(), months);
  const { f, set } = useForm({ amount: String((c.monthly * months) / 100), mode: 'upi' as PayMode, ref: '', note: '', day: today(), extend: 'cycle' as 'none' | 'cycle' | 'date', renewTo: nextDate });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    const amount = toPaise(f.amount);
    if (!amount) return setErr('Enter the amount received in rupees.');
    setBusy(true);
    try {
      await papi('POST', `/api/platform/companies/${c.id}/payments`, { amount, mode: f.mode, ref: f.ref, note: f.note, day: f.day, extend: f.extend, renewTo: f.extend === 'date' ? f.renewTo : undefined });
      changed(); toast('Payment recorded'); onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Record payment">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title={`Record payment · ${c.name}`} onClose={onClose} />
        <div className="body">
          <div className="row">
            <label className="fld"><span>Amount, ₹</span><input className="inp" required inputMode="decimal" value={f.amount} onChange={(e) => set('amount')(e.target.value)} /></label>
            <label className="fld"><span>Received on</span><input className="inp" type="date" required value={f.day} onChange={(e) => set('day')(e.target.value)} /></label>
          </div>
          <div className="row">
            <label className="fld"><span>Mode</span><select className="inp" value={f.mode} onChange={(e) => set('mode')(e.target.value as PayMode)}>{PAY_MODES.map((m) => <option key={m} value={m}>{PAY_MODE_LABEL[m]}</option>)}</select></label>
            <label className="fld"><span>Reference (UTR, cheque no.)</span><input className="inp" maxLength={80} value={f.ref} onChange={(e) => set('ref')(e.target.value)} /></label>
          </div>
          <label className="fld"><span>Note</span><input className="inp" maxLength={300} value={f.note} onChange={(e) => set('note')(e.target.value)} /></label>
          <label className="fld"><span>Renewal date</span><select className="inp" value={f.extend} onChange={(e) => set('extend')(e.target.value as 'none' | 'cycle' | 'date')}>
            <option value="cycle">Move on one {CYCLE_LABEL[c.cycle].toLowerCase()} cycle, to {fmtDY(nextDate)}</option>
            <option value="date">Set a date</option>
            <option value="none">Leave it ({c.renewsAt ? fmtDY(c.renewsAt) : 'no end date'})</option>
          </select></label>
          {f.extend === 'date' && <label className="fld"><span>New renewal date</span><input className="inp" type="date" required value={f.renewTo} onChange={(e) => set('renewTo')(e.target.value)} /></label>}
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Record payment'}</button></footer>
      </form>
    </Modal>
  );
}

function ActivityTab({ c }: { c: CompanyDetail }) {
  return (
    <Section title="Activity" sub="Changes made to this company from the console, newest first.">
      {c.audit.length ? <div className="tw"><table className="t">
        <thead><tr><th>When</th><th>What</th><th>Who</th><th>Detail</th></tr></thead>
        <tbody>{c.audit.map((a) => <tr key={a.id}><td style={{ whiteSpace: 'nowrap' }}>{when(a.ts)}</td><td>{actionLabel(a.action)}</td><td className="small">{a.adminEmail || 'system'}</td><td className="small muted pclip">{detailText(a)}</td></tr>)}</tbody>
      </table></div> : <Empty>Nothing recorded yet.</Empty>}
    </Section>
  );
}
