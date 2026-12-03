import { useEffect, useState, type FormEvent } from 'react';
import { PageHead, toast } from '../ui.tsx';
import { TEMPLATES, type WaTemplateKind } from '../../../shared/whatsapp-templates.ts';
import type { WhatsAppView } from '../../../shared/platform-api.ts';
import { useWhatsApp, papi, refresh } from './papi.ts';
import { Section, copyText } from './bits.tsx';

const KINDS: [WaTemplateKind, string][] = [['billPdf', 'Bill PDF + thank you'], ['bill', 'Bill receipt (text)'], ['daily', 'Daily closing summary'], ['reminder', 'Payment reminder']];

export function Settings() {
  const q = useWhatsApp();
  return <>
    <PageHead title="Settings" sub="WhatsApp Business messages for Pro shops." />
    <div className="pbody stack">
      <Explain />
      {q.isError && <div className="err-box">{q.error.message}</div>}
      {q.data && <WaForm v={q.data} />}
      <TestSend ready={!!q.data?.hasToken && !!q.data?.phoneNumberId} />
      <Guide />
    </div>
  </>;
}

/** What this page is for, in plain words, before any of the Meta terms. */
function Explain() {
  return (
    <Section title="How WhatsApp works in HouzzLens" sub="You only need this page for automatic sending on the Pro plan.">
      <div className="stack small">
        <p style={{ margin: 0 }}><b>Without any setup (every plan):</b> buttons such as “Send on WhatsApp” open WhatsApp on the shop’s own computer or phone with the message already typed. The shop presses Send, and it goes from the shop’s own WhatsApp number.</p>
        <p style={{ margin: 0 }}><b>With this page filled in (Pro shops):</b> HouzzLens sends by itself, with nobody pressing Send, from one WhatsApp Business number that you (the platform) own: each bill to the customer, a daily closing summary to the shop owner, and payment reminders for credit customers.</p>
        <p style={{ margin: 0 }}><b>To get there:</b> (1) register a WhatsApp Business number with Meta (Facebook) and get its <i>Phone number ID</i> and a <i>permanent access token</i>; (2) have Meta approve the three message texts (templates) shown at the bottom of this page; (3) paste the ID and token here, send a test to your own mobile, then tick “Send WhatsApp messages automatically” and save. Meta charges a small fee per message to the card on that WhatsApp account. The full steps are at the bottom.</p>
      </div>
    </Section>
  );
}

function WaForm({ v }: { v: WhatsAppView }) {
  const [f, setF] = useState({ enabled: v.enabled, billAsPdf: v.billAsPdf, phoneNumberId: v.phoneNumberId, accessToken: '', apiVersion: v.apiVersion, templates: v.templates });
  useEffect(() => { setF((o) => ({ ...o, enabled: v.enabled, billAsPdf: v.billAsPdf, phoneNumberId: v.phoneNumberId, apiVersion: v.apiVersion, templates: v.templates, accessToken: '' })); }, [v]);
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const save = async (clearToken = false) => {
    setErr(''); setBusy(true);
    try {
      await papi('PUT', '/api/platform/whatsapp', { ...f, accessToken: clearToken ? '' : f.accessToken, clearToken, enabled: clearToken ? false : f.enabled });
      refresh('p-wa'); toast(clearToken ? 'Access token removed' : 'WhatsApp settings saved');
    } catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void save(); };
  const tpl = (k: keyof typeof f.templates, val: string) => setF({ ...f, templates: { ...f.templates, [k]: val } });
  return (
    <form onSubmit={submit}><Section title="WhatsApp Cloud API" sub="One WhatsApp Business number sends bills, daily summaries and reminders for every Pro shop.">
      <div className="stack">
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /><span><b>Send WhatsApp messages automatically for Pro shops</b></span></label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={f.billAsPdf} onChange={(e) => setF({ ...f, billAsPdf: e.target.checked })} /><span>Send bills as a <b>PDF with a thank-you message</b> (needs the “bill_pdf” template below; if it is not approved yet, the text bill is sent instead)</span></label>
        <div className="row">
          <label className="fld"><span>Phone number ID</span><input className="inp code" inputMode="numeric" maxLength={30} value={f.phoneNumberId} onChange={(e) => setF({ ...f, phoneNumberId: e.target.value.replace(/\D/g, '') })} /></label>
          <label className="fld"><span>API version</span><input className="inp code" maxLength={10} value={f.apiVersion} onChange={(e) => setF({ ...f, apiVersion: e.target.value.trim() })} /></label>
        </div>
        <label className="fld"><span>Permanent access token {v.hasToken ? `(saved, ends in …${v.tokenHint}; leave empty to keep it)` : '(not saved yet)'}</span>
          <input className="inp code" type="password" autoComplete="off" maxLength={1000} value={f.accessToken} placeholder={v.hasToken ? '••••••••••••' + v.tokenHint : 'EAAG…'} onChange={(e) => setF({ ...f, accessToken: e.target.value })} /></label>
        <div className="row">
          {KINDS.map(([k, l]) => <label key={k} className="fld"><span>{l} template name</span><input className="inp code" maxLength={512} value={f.templates[k]} onChange={(e) => tpl(k, e.target.value.trim())} /></label>)}
          <label className="fld" style={{ flex: '0 1 120px' }}><span>Language</span><input className="inp code" maxLength={6} value={f.templates.lang} onChange={(e) => tpl('lang', e.target.value.trim())} /></label>
        </div>
        <div className="note">The token is kept on the server only. It is never shown again, not even here.</div>
        {err && <div className="form-err" role="alert">{err}</div>}
        <div className="pacts">
          <button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save WhatsApp settings'}</button>
          {v.hasToken && <button className="btn danger" type="button" disabled={busy} onClick={() => save(true)}>Remove token and turn off</button>}
        </div>
      </div>
    </Section></form>
  );
}

function TestSend({ ready }: { ready: boolean }) {
  const [to, setTo] = useState(''), [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; error?: string; id?: string } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setRes(null);
    try { setRes(await papi('POST', '/api/platform/whatsapp/test', { to })); }
    catch (x) { setRes({ ok: false, error: (x as Error).message }); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}><Section title="Send a test message" sub="Sends Meta’s ready-made “hello_world” message to your own mobile, to check the phone number ID and token are right. Works before your own templates are approved.">
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label className="fld"><span>Mobile number</span><input className="inp" inputMode="tel" maxLength={20} required value={to} placeholder="98450 12345" onChange={(e) => setTo(e.target.value)} /></label>
        <div><button className="btn" type="submit" disabled={busy || !ready}>{busy ? <span className="spin sm" /> : 'Send test'}</button></div>
      </div>
      {!ready && <div className="note" style={{ marginTop: 8 }}>Save the phone number ID and access token first.</div>}
      {res && <div className={'banner ' + (res.ok ? 'info' : 'bad')} style={{ marginTop: 10 }}><span>{res.ok ? `Sent. Message id ${res.id ?? ''}` : `Not sent: ${res.error ?? 'unknown error'}`}</span></div>}
    </Section></form>
  );
}

function Guide() {
  return (
    <Section title="Setting up WhatsApp" sub="Done once, by whoever runs HouzzLens. Takes about an hour, plus Meta’s template approval.">
      <ol className="pguide">
        <li>Create a <b>Meta Business account</b> at business.facebook.com and verify the business (Business settings → Security centre).</li>
        <li>In <b>developers.facebook.com</b>, create an app of type Business and add the <b>WhatsApp</b> product to it.</li>
        <li>Under WhatsApp → API setup, <b>add a phone number</b> that is not already used on the WhatsApp app, verify it by SMS, and copy its <b>Phone number ID</b> into the form above.</li>
        <li>In Business settings → Users → <b>System users</b>, add a system user (Admin), assign it the app and the WhatsApp account with full control, then <b>Generate new token</b> with the <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code> permissions and <b>no expiry</b>. Paste it above. This is the permanent token.</li>
        <li>Add a payment method to the WhatsApp account (Business settings → WhatsApp accounts → Payment settings); business-initiated messages are charged by Meta.</li>
        <li>In <b>WhatsApp Manager → Message templates</b>, create these four templates, category <b>Utility</b>, language English, with exactly this text. For “Bill PDF + thank you”, set the template’s <b>Header</b> to <b>Document</b> (HouzzLens attaches each bill’s PDF there):</li>
      </ol>
      <div className="ptpls">
        {KINDS.map(([k, l]) => {
          const t = TEMPLATES[k];
          return (
            <div key={k} className="ptpl">
              <div className="ptpl-h"><b>{l}</b> · <code>{t.name}</code><button className="btn sm" type="button" onClick={() => copyText(t.text, 'Template text copied')}>Copy text</button></div>
              {'header' in t && <div className="small"><b>Header:</b> {t.header}</div>}
              <p className="code">{t.text}</p>
              <div className="small muted">{t.params.map((p, i) => `{{${i + 1}}} ${p}`).join(' · ')}</div>
            </div>
          );
        })}
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>When Meta approves them (usually within a day), tick “Send WhatsApp messages automatically”, save, and send a test message to your own number. Template names above must match the names in WhatsApp Manager.</p>
    </Section>
  );
}
