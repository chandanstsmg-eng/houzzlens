import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { randomBytes } from 'node:crypto';
import { all, one, run } from '../db.ts';
import { need, needOwner, HttpError } from '../auth.ts';
import { sendWhatsApp, billMessage, canSend, waConfigured } from '../whatsapp.ts';
import { waNumber } from '../../shared/wa.ts';
import type { WaStatus, WaLogRow } from '../../shared/types.ts';

/** API sends of one bill allowed per hour, so a double click or a stuck button cannot spam a customer. */
const PER_BILL_HOUR = 3;
/** how long a bill's WhatsApp link keeps working */
export const BILL_LINK_DAYS = 90;

export async function whatsappRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;

  // what the screens need to decide between "send" and "open WhatsApp"; never includes the token
  app.get('/api/whatsapp/status', async (req): Promise<WaStatus> => {
    need(req);
    const plan = deps.has('whatsapp_auto'), configured = waConfigured(deps.whatsapp());
    return { plan, configured, canSend: canSend(deps) };
  });

  app.get('/api/whatsapp/log', async (req) => {
    needOwner(req);
    return all(db, 'SELECT * FROM wa_log ORDER BY id DESC LIMIT 100').map((r): WaLogRow => ({
      id: r.id, ts: r.ts, kind: r.kind, to: r.phone, ref: r.ref, status: r.status, error: r.error, msgId: r.msg_id,
    }));
  });

  /** A private link to this bill's PDF, for the WhatsApp message: long and random, so it cannot be guessed,
      and it stops working after BILL_LINK_DAYS. The link is served by the gateway at /b/<shop code>/<token>. */
  app.post('/api/sales/:id/link', async (req) => {
    need(req);
    const id = String((req.params as any).id).slice(0, 60);
    if (!one(db, 'SELECT 1 FROM sales WHERE id = ?', id)) throw new HttpError(404, 'That bill was not found.');
    const code = deps.company()?.code;
    if (!code) throw new HttpError(409, 'Bill links work on the platform server only.');
    const now = Date.now();
    let row = one(db, 'SELECT token FROM bill_links WHERE sale_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1', id, now + 7 * 864e5);
    if (!row) {
      const token = randomBytes(18).toString('base64url');
      run(db, 'INSERT INTO bill_links (token, sale_id, created_at, expires_at) VALUES (?, ?, ?, ?)', token, id, now, now + BILL_LINK_DAYS * 864e5);
      row = { token };
    }
    const path = `/b/${code}/${row.token}`;
    const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
    return { path, url: base ? base + path : null };
  });

  /** Owner: stop a bill's links working, e.g. when it was sent to the wrong number. A new one can be made later. */
  app.delete('/api/sales/:id/link', async (req) => {
    needOwner(req);
    const id = String((req.params as any).id).slice(0, 60);
    const n = run(db, 'DELETE FROM bill_links WHERE sale_id = ?', id).changes;
    return { ok: true, removed: Number(n) };
  });

  /** Send a bill on WhatsApp now: by API when this shop can, otherwise the wa.me link for the counter to open. */
  app.post('/api/sales/:id/whatsapp', async (req) => {
    need(req);
    const b = z.object({ phone: z.string().trim().max(20).optional() }).parse(req.body ?? {});
    const msg = billMessage(db, String((req.params as any).id).slice(0, 60), b.phone || undefined, deps);
    if (!msg) throw new HttpError(404, 'That bill was not found.');
    if (!waNumber(msg.to)) throw new HttpError(400, 'Enter the customer’s 10-digit mobile number.');
    if (canSend(deps)) {
      const recent = Number(one(db, `SELECT COUNT(*) AS n FROM wa_log WHERE ref = ? AND kind = 'bill' AND status = 'sent' AND ts > ?`, msg.ref, Date.now() - 3600e3)?.n || 0);
      if (recent >= PER_BILL_HOUR) throw new HttpError(429, 'This bill was already sent on WhatsApp several times in the last hour.');
    }
    const r = await sendWhatsApp(deps, msg);
    return { sent: r.sent, link: r.link, error: r.error };
  });
}
