import { PageHead, Empty, navigate } from '../ui.tsx';
import { fmt0 } from '../format.ts';
import { useOverview } from './papi.ts';
import { StatusPill, Renewal, actionLabel, ago, detailText } from './bits.tsx';

export function Overview() {
  const q = useOverview();
  const o = q.data;
  return <>
    <PageHead title="Overview" sub="Every customer company at a glance.">
      <button className="btn pri" type="button" onClick={() => navigate('/platform/companies/new')}>Create company</button>
    </PageHead>
    <div className="pbody">
      {q.isError && <div className="err-box">{q.error.message}</div>}
      {!o ? (!q.isError && <div className="empty"><span className="spin" /></div>) : <>
        <div className="stat-grid s5">
          <div className="tile"><span className="lab">Monthly recurring revenue</span><span className="val">{fmt0(o.mrr)}</span><span className="dl">Paying companies; trials would add {fmt0(o.mrrTrial)}</span></div>
          <div className="tile click" onClick={() => navigate('/platform/companies')}><span className="lab">Companies</span><span className="val">{o.companies}</span><span className="dl">{o.byPlan.standard} Standard · {o.byPlan.pro} Pro</span></div>
          <div className="tile"><span className="lab">Active / trial</span><span className="val">{o.byStatus.active} / {o.byStatus.trial}</span><span className="dl">{o.byStatus.grace} in grace</span></div>
          <div className="tile"><span className="lab">Read-only / suspended</span><span className="val">{o.byStatus.readonly} / {o.byStatus.suspended}</span><span className="dl">{o.byStatus.cancelled} cancelled</span></div>
          <div className="tile click" onClick={() => navigate('/platform/billing')}><span className="lab">Received, last 30 days</span><span className="val">{fmt0(o.paid30)}</span><span className="dl">Shops billed {fmt0(o.sales30)} in {o.bills30.toLocaleString('en-IN')} bills</span></div>
        </div>
        <div className="dgrid">
          <section className="panel">
            <header><h2>Companies needing attention</h2></header>
            <div className="pad">
              {o.attention.length ? <div className="tw"><table className="t">
                <thead><tr><th>Company</th><th>Status</th><th>Renewal</th><th>Why</th></tr></thead>
                <tbody>{o.attention.map((a) => (
                  <tr key={a.id} className="click" tabIndex={0} onClick={() => navigate(`/platform/companies/${a.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/platform/companies/${a.id}`); }}>
                    <td><b>{a.name}</b><span className="sub code">{a.code}</span></td>
                    <td><StatusPill s={a.display} /></td>
                    <td><Renewal renewsAt={a.renewsAt} daysLeft={a.daysLeft} /></td>
                    <td className="small">{a.reason}</td>
                  </tr>
                ))}</tbody>
              </table></div> : <Empty>Nothing needs attention. Every company is paid up.</Empty>}
            </div>
          </section>
          <section className="panel">
            <header><h2>Recent activity</h2><button className="linkbtn" type="button" onClick={() => navigate('/platform/audit')}>Audit log</button></header>
            <div className="pad">
              {o.audit.length ? <ul className="pfeed">{o.audit.map((a) => (
                <li key={a.id}><b>{actionLabel(a.action)}</b>{a.companyName && <> · {a.companyName}</>}
                  <span className="sub small muted">{a.adminEmail || 'system'} · {ago(a.ts)}</span>
                  {detailText(a) && <span className="sub small muted pclip">{detailText(a)}</span>}
                </li>
              ))}</ul> : <Empty>No activity yet.</Empty>}
            </div>
          </section>
        </div>
      </>}
    </div>
  </>;
}
