import { useState } from 'react';
import { PageHead, Loading, Empty, navigate, download } from '../ui.tsx';
import { qs } from '../api.ts';
import { fmt, fmt0, fmtDY, today, addDays } from '../format.ts';
import { PAY_MODES, PAY_MODE_LABEL } from '../../../shared/platform-api.ts';
import { usePayments, useCompanies, useOverview } from './papi.ts';
import { PaymentDlg } from './Company.tsx';
import { Renewal } from './bits.tsx';

export function Billing() {
  const ov = useOverview();
  const cos = useCompanies({});
  const [f, setF] = useState({ companyId: '', mode: '', from: addDays(today(), -89), to: today() });
  const q = usePayments(f);
  const [pay, setPay] = useState('');
  const payCo = cos.data?.find((c) => c.id === pay);
  const due = (cos.data || []).filter((c) => (c.status === 'active' || c.status === 'trial') && c.renewsAt && (c.info.daysLeft ?? 99) <= 14)
    .sort((a, b) => (a.info.daysLeft ?? 0) - (b.info.daysLeft ?? 0));
  return <>
    <PageHead title="Billing" sub="Money received from companies, and renewals coming up.">
      <button className="btn" type="button" onClick={() => download('/api/platform/payments.csv' + qs(f))}>Export CSV</button>
    </PageHead>
    <div className="pbody">
      <div className="stat-grid">
        <div className="tile"><span className="lab">Monthly recurring revenue</span><span className="val">{ov.data ? fmt0(ov.data.mrr) : '…'}</span><span className="dl">Active companies, monthly price</span></div>
        <div className="tile"><span className="lab">Received, last 30 days</span><span className="val">{ov.data ? fmt0(ov.data.paid30) : '…'}</span></div>
        <div className="tile"><span className="lab">Received in this view</span><span className="val">{q.data ? fmt0(q.data.total) : '…'}</span><span className="dl">{q.data?.count ?? 0} payments</span></div>
        <div className="tile"><span className="lab">Renewals in the next 14 days</span><span className="val">{due.length}</span></div>
      </div>

      {due.length > 0 && <section className="panel psec">
        <header><h2>Renewal date is close</h2></header>
        <div className="pad"><div className="tw"><table className="t">
          <thead><tr><th>Company</th><th>Renewal</th><th className="r">Monthly</th><th /></tr></thead>
          <tbody>{due.map((c) => <tr key={c.id}>
            <td><button className="linkbtn" type="button" onClick={() => navigate(`/platform/companies/${c.id}`)}>{c.name}</button><span className="sub code">{c.code}</span></td>
            <td><Renewal renewsAt={c.renewsAt} daysLeft={c.info.daysLeft} /></td>
            <td className="r">{fmt0(c.monthly)}</td>
            <td className="r"><button className="btn sm" type="button" onClick={() => setPay(c.id)}>Record payment</button></td>
          </tr>)}</tbody>
        </table></div></div>
      </section>}

      <div className="bar">
        <label className="fld grow"><span>Company</span><select className="inp" value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value })}>
          <option value="">All companies</option>{(cos.data || []).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}</select></label>
        <label className="fld"><span>Mode</span><select className="inp" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="">All</option>{PAY_MODES.map((m) => <option key={m} value={m}>{PAY_MODE_LABEL[m]}</option>)}</select></label>
        <label className="fld"><span>From</span><input className="inp" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="fld"><span>To</span><input className="inp" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="fld"><span>Record a payment for</span><select className="inp" value="" onChange={(e) => setPay(e.target.value)}>
          <option value="">Choose company…</option>{(cos.data || []).filter((c) => c.status !== 'cancelled').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      {q.isError && <div className="err-box">{q.error.message}</div>}
      <div className="tw"><table className="t">
        <thead><tr><th>Date</th><th>Company</th><th className="r">Amount</th><th>Mode</th><th>Reference</th><th>Renewed to</th><th>Recorded by</th></tr></thead>
        <tbody>{!q.data ? <Loading cols={7} /> : q.data.rows.length ? q.data.rows.map((p) => (
          <tr key={p.id}>
            <td>{fmtDY(p.day)}</td>
            <td><button className="linkbtn" type="button" onClick={() => navigate(`/platform/companies/${p.companyId}`)}>{p.companyName}</button><span className="sub code">{p.companyCode}</span></td>
            <td className="r"><b>{fmt(p.amount)}</b></td><td>{PAY_MODE_LABEL[p.mode] ?? p.mode}</td>
            <td>{p.ref}{p.note && <span className="sub">{p.note}</span>}</td>
            <td>{p.periodTo ? fmtDY(p.periodTo) : '—'}</td><td className="small muted">{p.adminEmail}</td>
          </tr>
        )) : <tr><td colSpan={7}><Empty>No payments in this period.</Empty></td></tr>}</tbody>
      </table></div>
    </div>
    {payCo && <PaymentDlg c={payCo} onClose={() => setPay('')} />}
  </>;
}
