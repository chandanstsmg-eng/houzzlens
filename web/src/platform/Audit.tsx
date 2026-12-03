import { useState } from 'react';
import { PageHead, Loading, Empty, navigate } from '../ui.tsx';
import { useAudit, useCompanies } from './papi.ts';
import { actionLabel, detailText, when } from './bits.tsx';

const SIZE = 50;

export function Audit() {
  const cos = useCompanies({});
  const [f, setF] = useState({ companyId: '', action: '', admin: '' });
  const [page, setPage] = useState(1);
  const q = useAudit({ ...f, page, size: SIZE });
  const set = (k: keyof typeof f) => (v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / SIZE)) : 1;
  return <>
    <PageHead title="Audit log" sub="Every change made in the console and every console sign-in, newest first." />
    <div className="pbody">
      <div className="bar">
        <label className="fld grow"><span>Company</span><select className="inp" value={f.companyId} onChange={(e) => set('companyId')(e.target.value)}>
          <option value="">All</option>{(cos.data || []).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}</select></label>
        <label className="fld"><span>Action</span><select className="inp" value={f.action} onChange={(e) => set('action')(e.target.value)}>
          <option value="">All</option>
          <option value="company.">Companies</option><option value="payment.">Payments</option><option value="settings.">Settings</option><option value="admin.">Administrators</option><option value="export.">Exports</option>
          {(q.data?.actions || []).map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
        </select></label>
        <label className="fld"><span>Administrator</span><input className="inp" value={f.admin} placeholder="e-mail" onChange={(e) => set('admin')(e.target.value)} /></label>
      </div>
      {q.isError && <div className="err-box">{q.error.message}</div>}
      <div className="tw"><table className="t">
        <thead><tr><th>When</th><th>What</th><th>Company</th><th>Who</th><th>Detail</th><th>From</th></tr></thead>
        <tbody>{!q.data ? <Loading cols={6} /> : q.data.rows.length ? q.data.rows.map((a) => (
          <tr key={a.id}>
            <td style={{ whiteSpace: 'nowrap' }}>{when(a.ts)}</td>
            <td><span className={a.action === 'admin.login_failed' ? 'pbad' : ''}>{actionLabel(a.action)}</span></td>
            <td>{a.companyId ? <button className="linkbtn" type="button" onClick={() => navigate(`/platform/companies/${a.companyId}`)}>{a.companyName || a.companyId}</button> : <span className="muted">—</span>}</td>
            <td className="small">{a.adminEmail || 'system'}</td>
            <td className="small muted pclip" title={detailText(a)}>{detailText(a)}</td>
            <td className="small muted code">{a.ip}</td>
          </tr>
        )) : <tr><td colSpan={6}><Empty>Nothing matches.</Empty></td></tr>}</tbody>
      </table></div>
      {q.data && q.data.total > SIZE && (
        <div className="ppager">
          <button className="btn sm" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>
          <span className="small muted">Page {page} of {pages} · {q.data.total.toLocaleString('en-IN')} entries</span>
          <button className="btn sm" type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</button>
        </div>
      )}
    </div>
  </>;
}
