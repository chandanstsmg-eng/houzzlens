/* WhatsApp for shops.
   Every plan: click-to-chat links (wa.me) that open WhatsApp on the counter with the message typed in.
   Pro, when the platform has a WhatsApp Business Cloud API number set up: messages go out by themselves
   using Meta-approved templates, and each one is logged in the shop's wa_log.

   INTERFACE (others code against this; keep the signatures):
     waLink(phone, text)                        -> https://wa.me/... link, Indian 10-digit numbers get 91
     sendWhatsApp(deps, msg)                    -> sends by API when allowed and configured, else returns the link
     testSend(cfg, to)                          -> platform console "send a test message" with the given config

   Safety: nothing here ever throws to the caller, a send gives up after 10 seconds, and the access token
   never leaves this file (not in results, not in wa_log, not in logs). */
import type { Deps } from './app.ts';
import type { WhatsAppConfig } from './platform/registry.ts';
import { type DB, all, one, run, hourOf, dayKey } from './db.ts';
import { stats } from './routes/money.ts';
import { loadSale } from './routes/sales.ts';
import { makeBillPDF } from '../web/src/billpdf.ts';
import { setTz } from '../web/src/format.ts';
import type { Shop } from '../shared/types.ts';
import { waLink as link, waNumber, cleanParam, rupees, waDay, billText, billParams } from '../shared/wa.ts';

export type WaKind = 'bill' | 'daily' | 'reminder';
export interface WaMessage {
  to: string;
  kind: WaKind;
  /** template body parameters, in the order the approved template expects them */
  params: string[];
  /** the same message as plain text, used for the wa.me link fallback */
  text: string;
  /** what it is about, e.g. a bill or customer id, for the log */
  ref?: string;
  /** bills: makes the bill PDF, sent as a document with the thank-you template when the platform allows */
  pdf?: () => Promise<{ data: Buffer; filename: string }>;
}
export interface WaResult { sent: boolean; link: string; error?: string; id?: string }

/** Tests shorten this; production waits at most 10 seconds for Meta. */
export const waOpts = { timeoutMs: 10_000 };

export function waLink(phone: string, text = '') {
  return link(phone, text);
}

/** The platform has a sending number and token, and has switched sending on. */
export function waConfigured(cfg: WhatsAppConfig | null | undefined): cfg is WhatsAppConfig {
  return !!(cfg && cfg.enabled && cfg.phoneNumberId && cfg.accessToken);
}
/** This shop may send by API right now. */
export const canSend = (deps: Deps) => deps.has('whatsapp_auto') && waConfigured(deps.whatsapp()) && !deps.company()?.readOnly;

/** Removes the token from any text that might echo it (an error message from Meta, an exception). */
const scrub = (s: string, token: string) => (token ? s.split(token).join('***') : s).slice(0, 300);

/** One template message through the Cloud API. Never throws. */
async function post(cfg: WhatsAppConfig, to: string, template: string, lang: string, params: string[], doc?: { id: string; filename: string }): Promise<{ ok: boolean; id?: string; error?: string }> {
  const token = String(cfg.accessToken || '');
  try {
    // these go into the URL: allow only what Meta uses, so a bad setting cannot point the request elsewhere
    const ver = /^v\d{1,3}\.\d{1,3}$/.test(cfg.apiVersion) ? cfg.apiVersion : 'v21.0';
    if (!/^\d{5,30}$/.test(String(cfg.phoneNumberId))) return { ok: false, error: 'The WhatsApp phone number ID is not valid.' };
    if (!/^[a-z0-9_]{1,512}$/.test(template)) return { ok: false, error: `The template name "${template.slice(0, 60)}" is not valid.` };
    const body: any = { messaging_product: 'whatsapp', to, type: 'template', template: { name: template, language: { code: lang } } };
    const components: any[] = [];
    if (doc) components.push({ type: 'header', parameters: [{ type: 'document', document: { id: doc.id, filename: doc.filename } }] });
    if (params.length) components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text: cleanParam(text) })) });
    if (components.length) body.template.components = components;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), waOpts.timeoutMs);
    try {
      const res = await fetch(`https://graph.facebook.com/${ver}/${cfg.phoneNumberId}/messages`, {
        method: 'POST', signal: ac.signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const e = data?.error;
        const msg = e ? [e.message, e.error_data?.details].filter(Boolean).join(': ') + (e.code ? ` (code ${e.code})` : '') : `WhatsApp answered ${res.status}.`;
        return { ok: false, error: scrub(String(msg), token) };
      }
      const id = data?.messages?.[0]?.id;
      return id ? { ok: true, id: String(id).slice(0, 200) } : { ok: false, error: 'WhatsApp did not confirm the message.' };
    } finally {
      clearTimeout(timer);
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') return { ok: false, error: 'WhatsApp did not answer within 10 seconds.' };
    return { ok: false, error: scrub('Could not reach WhatsApp: ' + String(e?.message || e), token) };
  }
}

/** Uploads a PDF to WhatsApp and returns its media id, for a document message. Never throws. */
async function upload(cfg: WhatsAppConfig, data: Buffer, filename: string): Promise<{ ok: boolean; id?: string; error?: string }> {
  const token = String(cfg.accessToken || '');
  const ver = /^v\d{1,3}\.\d{1,3}$/.test(cfg.apiVersion) ? cfg.apiVersion : 'v21.0';
  if (!/^\d{5,30}$/.test(String(cfg.phoneNumberId))) return { ok: false, error: 'The WhatsApp phone number ID is not valid.' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), waOpts.timeoutMs);
  try {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', 'application/pdf');
    form.set('file', new Blob([new Uint8Array(data)], { type: 'application/pdf' }), filename);
    const res = await fetch(`https://graph.facebook.com/${ver}/${cfg.phoneNumberId}/media`, { method: 'POST', signal: ac.signal, headers: { Authorization: `Bearer ${token}` }, body: form });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j?.id) return { ok: false, error: scrub(String(j?.error?.message || `WhatsApp answered ${res.status} to the PDF upload.`), token) };
    return { ok: true, id: String(j.id).slice(0, 200) };
  } catch (e: any) {
    return { ok: false, error: e?.name === 'AbortError' ? 'WhatsApp did not take the PDF within 10 seconds.' : scrub('Could not upload the PDF: ' + String(e?.message || e), token) };
  } finally { clearTimeout(timer); }
}

function log(db: DB, kind: string, phone: string, ref: string, status: 'sent' | 'failed' | 'link', error = '', msgId = '') {
  try {
    run(db, 'INSERT INTO wa_log (ts, kind, phone, ref, status, error, msg_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      Date.now(), kind, String(phone).slice(0, 20), String(ref).slice(0, 60), status, error.slice(0, 300), msgId);
    // keep the log small: the last 2,000 messages are plenty
    if (Math.random() < 0.02) run(db, 'DELETE FROM wa_log WHERE id <= (SELECT id FROM wa_log ORDER BY id DESC LIMIT 1 OFFSET 2000)');
  } catch { /* logging must never break sending or billing */ }
}

/** Sends by API when the plan has it and the platform is set up; otherwise gives back the wa.me link. Never throws. */
export async function sendWhatsApp(deps: Deps, msg: WaMessage): Promise<WaResult> {
  const fallback = link(msg.to, msg.text);
  try {
    const cfg = deps.whatsapp();
    if (!canSend(deps) || !waConfigured(cfg)) {
      log(deps.db, msg.kind, msg.to, msg.ref || '', 'link');
      return { sent: false, link: fallback };
    }
    // one shared business number sends for every shop: a runaway counter must not get it flagged by Meta
    const hourCap = Number(process.env.WA_SENDS_PER_HOUR || 200);
    const lastHour = Number(one(deps.db, `SELECT COUNT(*) AS n FROM wa_log WHERE status = 'sent' AND ts > ?`, Date.now() - 3600e3)?.n || 0);
    if (lastHour >= hourCap) {
      const error = 'This shop has sent its hourly limit of WhatsApp messages. Try again later.';
      log(deps.db, msg.kind, msg.to, msg.ref || '', 'failed', error);
      return { sent: false, link: fallback, error };
    }
    const to = waNumber(msg.to);
    if (!to) {
      const error = 'Not a valid mobile number.';
      log(deps.db, msg.kind, msg.to, msg.ref || '', 'failed', error);
      return { sent: false, link: fallback, error };
    }
    // bills go as a PDF with the thank-you template when the platform has it; if that fails for any reason
    // (template not approved yet, upload refused) the plain bill message still goes, so no customer misses it
    if (msg.kind === 'bill' && msg.pdf && cfg.billAsPdf !== false && cfg.templates?.billPdf) {
      const f = await msg.pdf().catch(() => null);
      const up = f ? await upload(cfg, f.data, f.filename) : { ok: false, error: 'The bill PDF could not be made.' };
      const r = up.ok ? await post(cfg, to, cfg.templates.billPdf, cfg.templates?.lang || 'en', msg.params, { id: up.id!, filename: f!.filename }) : up;
      if (r.ok) {
        log(deps.db, 'bill', to, msg.ref || '', 'sent', '', r.id || '');
        return { sent: true, link: fallback, id: r.id };
      }
      log(deps.db, 'bill', to, msg.ref || '', 'failed', 'PDF: ' + (r.error || 'not sent') + ' (sending the text bill instead)');
    }
    const name = cfg.templates?.[msg.kind] || msg.kind;
    const r = await post(cfg, to, name, cfg.templates?.lang || 'en', msg.params);
    log(deps.db, msg.kind, to, msg.ref || '', r.ok ? 'sent' : 'failed', r.error || '', r.id || '');
    return r.ok ? { sent: true, link: fallback, id: r.id } : { sent: false, link: fallback, error: r.error };
  } catch {
    return { sent: false, link: fallback, error: 'The message could not be sent.' };
  }
}

/** Platform console: sends Meta's built-in hello_world template, so a setup can be checked before the
    shop templates are approved. Works whether or not sending is switched on. Never throws. */
export async function testSend(cfg: WhatsAppConfig, to: string): Promise<{ ok: boolean; error?: string; id?: string }> {
  try {
    if (!cfg?.phoneNumberId || !cfg?.accessToken) return { ok: false, error: 'Enter the phone number ID and the access token first.' };
    const n = waNumber(to);
    if (!n) return { ok: false, error: 'Enter a 10-digit mobile number to send the test to.' };
    const r = await post(cfg, n, 'hello_world', 'en_US', []);
    return r.ok ? { ok: true, id: r.id } : { ok: false, error: r.error };
  } catch {
    return { ok: false, error: 'The test message could not be sent.' };
  }
}

/* ----- bills ----- */

/** The bill PDF exactly as the counter prints it, made on the server (same drawing code as the browser). */
export async function billPdfFile(deps: Deps, saleId: string): Promise<{ data: Buffer; filename: string }> {
  const { jsPDF } = await import('jspdf');
  const sale = loadSale(deps.db, saleId, false);
  const shop = one(deps.db, 'SELECT name, addr, phone, gstin, prefix, footer, tz, paper, default_gst, markup, cover_days FROM settings WHERE id = 1') as Shop | undefined;
  if (!sale || !shop) throw new Error('bill not found');
  setTz(deps.tz());   // synchronous from here on, so another shop's time zone cannot slip in
  // WhatsApp shows a page better than a till roll, so 80 mm shops send an A5 page
  const doc = makeBillPDF(jsPDF, sale, shop, shop.paper === '80mm' ? 'a5' : shop.paper);
  return { data: Buffer.from(doc.output('arraybuffer')), filename: `Bill-${sale.no}.pdf`.replace(/[^\w.-]/g, '_') };
}

/** The bill as a WhatsApp message (template parameters and the same text for the link). */
export function billMessage(db: DB, saleId: string, to?: string, deps?: Deps): WaMessage | null {
  const s = one(db, 'SELECT id, no, day, total, cust_name, cust_phone FROM sales WHERE id = ?', saleId);
  if (!s) return null;
  const shop = one(db, 'SELECT name, footer FROM settings WHERE id = 1');
  const items = Number(one(db, 'SELECT COUNT(*) AS n FROM sale_lines WHERE sale_id = ?', saleId)?.n || 0);
  const facts = { shop: shop?.name || 'our shop', footer: shop?.footer || '', no: s.no, day: s.day, items, total: s.total, customer: s.cust_name || '' };
  return { to: to ?? s.cust_phone ?? '', kind: 'bill', ref: s.no, params: billParams(facts), text: billText(facts), pdf: deps ? () => billPdfFile(deps, saleId) : undefined };
}

/** After a sale is saved: sends the bill to the customer if the shop asked for it. Fire and forget:
    returns at once, never throws, never touches the sale. */
export function autoBill(deps: Deps, saleId: string) {
  try {
    if (!canSend(deps)) return;
    const on = one(deps.db, 'SELECT wa_auto_bill FROM settings WHERE id = 1')?.wa_auto_bill;
    if (!on) return;
    const msg = billMessage(deps.db, saleId, undefined, deps);
    if (!msg || !waNumber(msg.to)) return;
    void sendWhatsApp(deps, msg).catch(() => { /* already logged */ });
  } catch { /* never affects the bill */ }
}

/* ----- daily closing summary ----- */

/** Up to 5 low or sold-out product names, for the summary. */
function lowStockText(db: DB) {
  const rows = all(db, `SELECT name FROM products WHERE active = 1 AND stock_m <= min_m ORDER BY (stock_m > 0), name COLLATE NOCASE LIMIT 6`);
  const n = Number(one(db, 'SELECT COUNT(*) AS n FROM products WHERE active = 1 AND stock_m <= min_m')?.n || 0);
  if (!n) return 'none';
  const names = rows.slice(0, 5).map((r) => r.name).join(', ');
  return n > 5 ? `${names} and ${n - 5} more` : names;
}

export function dailyMessage(db: DB, day: string, tz: string, to: string): WaMessage {
  const shop = one(db, 'SELECT name FROM settings WHERE id = 1')?.name || 'Shop';
  const st = stats(db, day, day, tz);
  const low = lowStockText(db);
  const params = [shop, waDay(day), String(st.bills), rupees(st.net), rupees(st.mode.cash), rupees(st.mode.upi), low];
  const text = `${shop} closing for ${waDay(day)}: ${st.bills} bills, sales Rs ${rupees(st.net)}, cash Rs ${rupees(st.mode.cash)}, UPI Rs ${rupees(st.mode.upi)}. Low stock: ${low}.`;
  return { to, kind: 'daily', ref: day, params: params.map((p) => cleanParam(p, 400)), text };
}

const sending = new WeakSet<object>();
const MAX_DAILY_TRIES = 3;

/** Sends today's closing summary to the owner once, after the hour the owner chose.
    Called every few minutes for each Pro company. Returns true when it sent one now. Never throws. */
export async function dailyTick(deps: Deps, now = Date.now()): Promise<boolean> {
  const { db } = deps;
  if (sending.has(db)) return false;
  try {
    if (!canSend(deps)) return false;
    const s = one(db, 'SELECT wa_daily, wa_daily_hour, wa_owner_phone FROM settings WHERE id = 1');
    if (!s?.wa_daily || !waNumber(s.wa_owner_phone || '')) return false;
    const tz = deps.tz(), day = dayKey(now, tz);
    if (hourOf(now, tz) < Number(s.wa_daily_hour ?? 21)) return false;
    if (one(db, `SELECT v FROM meta WHERE k = 'wa_daily_sent'`)?.v === day) return false;
    const tries = one(db, `SELECT v FROM meta WHERE k = 'wa_daily_try'`)?.v || '';
    const n = tries.startsWith(day + ':') ? Number(tries.slice(day.length + 1)) || 0 : 0;
    if (n >= MAX_DAILY_TRIES) return false;
    sending.add(db);
    const put = (k: string, v: string) => run(db, 'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
    put('wa_daily_try', `${day}:${n + 1}`);
    const r = await sendWhatsApp(deps, dailyMessage(db, day, tz, s.wa_owner_phone));
    // a failure is tried again on the next tick, at most 3 times a day
    if (r.sent || n + 1 >= MAX_DAILY_TRIES) put('wa_daily_sent', day);
    return r.sent;
  } catch {
    return false;
  } finally {
    sending.delete(db);
  }
}
