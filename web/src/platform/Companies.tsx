import { useState, type FormEvent } from 'react';
import { PageHead, SearchBox, Loading, Empty, navigate, download, toast } from '../ui.tsx';
import { fmt0, addDays, today } from '../format.ts';
import { PLANS, PLAN_LABEL, type Plan } from '../../../shared/plans.ts';
import { CYCLES, CYCLE_LABEL, type Cycle, type CompanyRow } from '../../../shared/platform-api.ts';
import { useCompanies, usePlans, papi, refresh } from './papi.ts';
import { StatusPill, PlanPill, Renewal, ago, copyText, toPaise, useForm } from './bits.tsx';

const STATUS_OPTS: [string, string][] = [['', 'All'], ['attention', 'Needs attention'], ['active', 'Active'], ['trial', 'Trial'], ['grace', 'Grace'], ['readonly', 'Read-only'], ['suspended', 'Suspended'], ['cancelled', 'Cancelled']];

export function Companies() {
  const [find, setFind] = useState(''), [status, setStatus] = useState(''), [plan, setPlan] = useState('');
  const q = useCompanies({ q: find.trim(), status, plan });
  return <>
    <PageHead title="Companies" sub="Every customer company: plan, renewal and how much they use HouzzLens.">
      <button className="btn" type="button" onClick={() => download('/api/platform/companies.csv')}>Export CSV</button>
      <button className="btn pri" type="button" onClick={() => navigate('/platform/companies/new')}>Create company</button>
    </PageHead>
    <div className="pbody">
      <div className="bar">
        <SearchBox value={find} onChange={setFind} placeholder="Search name, code, contact, city or GSTIN…" />
        <label className="fld"><span>Status</span><select className="inp" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUS_OPTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="fld"><span>Plan</span><select className="inp" value={plan} onChange={(e) => setPlan(e.target.value)}><option value="">All plans</option>{PLANS.map((p) => <option key={p} value={p}>{PLAN_LABEL[p]}</option>)}</select></label>
      </div>
      {q.isError && <div className="err-box">{q.error.message}</div>}
      <div className="tw"><table className="t">
        <thead><tr><th>Company</th><th>Plan</th><th>Status</th><th>Renewal</th><th>Last activity</th><th className="r">Bills 30d</th><th className="r">Sales 30d</th><th className="r">Monthly</th></tr></thead>
        <tbody>{!q.data ? <Loading cols={8} /> : q.data.length ? q.data.map((c) => <Row key={c.id} c={c} />)
          : <tr><td colSpan={8}><Empty>{find || status || plan ? 'No company matches.' : 'No companies yet. Create the first one.'}</Empty></td></tr>}</tbody>
      </table></div>
    </div>
  </>;
}

function Row({ c }: { c: CompanyRow }) {
  const open = () => navigate(`/platform/companies/${c.id}`);
  const last = Math.max(c.usage?.lastBill || 0, c.usage?.lastSeen || 0);
  return (
    <tr className="click" tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}>
      <td><b>{c.name}</b><span className="sub"><span className="code">{c.code}</span>{c.city && ` · ${c.city}`}</span></td>
      <td><PlanPill p={c.plan} /></td>
      <td><StatusPill s={c.display} /></td>
      <td><Renewal renewsAt={c.renewsAt} daysLeft={c.info.daysLeft} /></td>
      <td>{c.usage ? ago(last) : <span className="muted">—</span>}</td>
      <td className="r">{c.usage ? c.usage.bills30.toLocaleString('en-IN') : '—'}</td>
      <td className="r">{c.usage ? fmt0(c.usage.sales30) : '—'}</td>
      <td className="r">{fmt0(c.monthly)}{c.price >= 0 && <span className="sub">custom</span>}</td>
    </tr>
  );
}

interface Created { company: CompanyRow; ownerName: string; ownerPassword: string; passwordGenerated: boolean }

export function NewCompany() {
  const plans = usePlans();
  const { f, set } = useForm({
    code: '', name: '', legalName: '', contactName: '', contactEmail: '', contactPhone: '', city: '', state: '', gstin: '', notes: '',
    plan: 'standard' as Plan, status: 'trial' as 'trial' | 'active', renewsAt: addDays(today(), 14), cycle: 'monthly' as Cycle, price: '',
    ownerName: '', ownerPin: '', ownerPassword: '',
  });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [done, setDone] = useState<Created | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (!/^\d{4}$/.test(f.ownerPin)) return setErr('The owner PIN must be 4 digits.');
    if (f.ownerPassword && f.ownerPassword.length < 8) return setErr('The owner password must be at least 8 characters, or leave it empty to make one.');
    const price = f.price.trim() ? toPaise(f.price) : -1;
    if (price === null) return setErr('Enter the monthly price in rupees, or leave it empty for the plan price.');
    setBusy(true);
    try {
      const r = await papi<Created>('POST', '/api/platform/companies', { ...f, price, ownerPassword: f.ownerPassword || undefined });
      refresh('p-companies', 'p-overview');
      setDone(r);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  if (done) return <Handover d={done} />;
  const planPrice = plans.data?.prices[f.plan];
  return <>
    <PageHead title="Create company" sub="A new customer shop with its own data, its owner and a subscription.">
      <button className="btn" type="button" onClick={() => navigate('/platform/companies')}>Cancel</button>
    </PageHead>
    <form className="pbody pform" onSubmit={submit}>
      <section className="panel psec"><header><h2>Company</h2></header><div className="pad stack">
        <div className="row">
          <label className="fld" style={{ flex: '2 1 240px' }}><span>Shop name (on bills)</span><input className="inp" required maxLength={60} value={f.name} onChange={(e) => set('name')(e.target.value)} /></label>
          <label className="fld"><span>Shop code (sign-in, cannot change later)</span><input className="inp code" required maxLength={30} value={f.code} placeholder="for example sri-balaji"
            onChange={(e) => set('code')(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} autoCapitalize="none" spellCheck={false} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>Legal name</span><input className="inp" maxLength={100} value={f.legalName} onChange={(e) => set('legalName')(e.target.value)} /></label>
          <label className="fld"><span>GSTIN</span><input className="inp" maxLength={15} value={f.gstin} onChange={(e) => set('gstin')(e.target.value.toUpperCase())} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>Contact person</span><input className="inp" maxLength={60} value={f.contactName} onChange={(e) => set('contactName')(e.target.value)} /></label>
          <label className="fld"><span>Phone</span><input className="inp" maxLength={20} inputMode="tel" value={f.contactPhone} onChange={(e) => set('contactPhone')(e.target.value)} /></label>
          <label className="fld"><span>E-mail</span><input className="inp" type="email" maxLength={200} value={f.contactEmail} onChange={(e) => set('contactEmail')(e.target.value)} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>City</span><input className="inp" maxLength={60} value={f.city} onChange={(e) => set('city')(e.target.value)} /></label>
          <label className="fld"><span>State</span><input className="inp" maxLength={60} value={f.state} onChange={(e) => set('state')(e.target.value)} /></label>
        </div>
        <label className="fld"><span>Notes (only the platform sees these)</span><textarea className="inp" maxLength={1000} rows={2} value={f.notes} onChange={(e) => set('notes')(e.target.value)} /></label>
      </div></section>

      <section className="panel psec"><header><h2>Subscription</h2></header><div className="pad stack">
        <div className="row">
          <label className="fld"><span>Plan</span><select className="inp" value={f.plan} onChange={(e) => set('plan')(e.target.value as Plan)}>{PLANS.map((p) => <option key={p} value={p}>{PLAN_LABEL[p]}</option>)}</select></label>
          <label className="fld"><span>Start as</span><select className="inp" value={f.status} onChange={(e) => set('status')(e.target.value as 'trial' | 'active')}><option value="trial">Trial</option><option value="active">Active (paying)</option></select></label>
          <label className="fld"><span>{f.status === 'trial' ? 'Trial ends on' : 'Renews on'}</span><input className="inp" type="date" value={f.renewsAt} onChange={(e) => set('renewsAt')(e.target.value)} /></label>
        </div>
        <div className="row">
          <label className="fld"><span>Billing cycle</span><select className="inp" value={f.cycle} onChange={(e) => set('cycle')(e.target.value as Cycle)}>{CYCLES.map((c) => <option key={c} value={c}>{CYCLE_LABEL[c]}</option>)}</select></label>
          <label className="fld"><span>Monthly price, ₹ (empty: plan price{planPrice !== undefined ? ` ${fmt0(planPrice)}` : ''})</span><input className="inp" inputMode="decimal" value={f.price} onChange={(e) => set('price')(e.target.value)} /></label>
        </div>
      </div></section>

      <section className="panel psec"><header><h2>Owner</h2></header><div className="pad stack">
        <div className="row">
          <label className="fld"><span>Owner name</span><input className="inp" required maxLength={30} value={f.ownerName} onChange={(e) => set('ownerName')(e.target.value)} /></label>
          <label className="fld"><span>Owner PIN, 4 digits (unlocks the counter)</span><input className="inp" required inputMode="numeric" maxLength={4} autoComplete="off" value={f.ownerPin} onChange={(e) => set('ownerPin')(e.target.value.replace(/\D/g, ''))} /></label>
          <label className="fld"><span>Owner password (empty: make a strong one)</span><input className="inp" type="text" autoComplete="new-password" maxLength={200} value={f.ownerPassword} onChange={(e) => set('ownerPassword')(e.target.value)} /></label>
        </div>
        <div className="note">The owner password connects a new counter (computer or tablet) to the shop. The PIN unlocks it every day.</div>
      </div></section>
      {err && <div className="form-err" role="alert">{err}</div>}
      <div><button className="btn pri big" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Create company'}</button></div>
    </form>
  </>;
}

function Handover({ d }: { d: Created }) {
  const url = location.origin + '/s/' + d.company.code;
  const all = `${d.company.name} is ready on HouzzLens.

Shop link: ${url}
Owner: ${d.ownerName}
Owner password: ${d.ownerPassword}
Owner PIN: the 4-digit PIN you chose

First time on each counter computer: open the shop link and enter the owner password once. After that, just open ${location.origin} and sign in with the PIN (owner and cashiers).
(Shop code, if ever asked: ${d.company.code})`;
  return <>
    <PageHead title="Company created" sub="Hand these details to the shop owner. The password is shown only now." />
    <div className="pbody">
      <section className="panel psec phandover">
        <header><h2>{d.company.name}</h2><button className="btn pri sm" type="button" onClick={() => copyText(all, 'Handover details copied')}>Copy all</button></header>
        <div className="pad">
          <dl className="pdl">
            <dt>Shop link</dt><dd><code>{url}</code> <button className="btn sm" type="button" onClick={() => copyText(url, 'Shop link copied')}>Copy</button><div className="small muted">Open it once on each counter: it goes straight to the owner password.</div></dd>
            <dt>Shop code</dt><dd><code>{d.company.code}</code></dd>
            <dt>Owner</dt><dd>{d.ownerName}</dd>
            <dt>Owner password</dt><dd><code>{d.ownerPassword}</code> <button className="btn sm" type="button" onClick={() => copyText(d.ownerPassword, 'Password copied')}>Copy</button></dd>
            <dt>Owner PIN</dt><dd>The 4-digit PIN entered on the form. Tell the owner in person; it is not shown again.</dd>
          </dl>
          <div className="banner warn" style={{ marginTop: 12 }}><span>{d.passwordGenerated ? 'This password was made for the owner and is not stored anywhere readable. ' : ''}Copy it now. If it is lost, reset it from the company page.</span></div>
        </div>
      </section>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn pri" type="button" onClick={() => navigate(`/platform/companies/${d.company.id}`)}>Open company</button>
        <button className="btn" type="button" onClick={() => { toast('Ready for the next one'); location.reload(); }}>Create another</button>
      </div>
    </div>
  </>;
}
