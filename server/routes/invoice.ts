import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import Anthropic from '@anthropic-ai/sdk';
import type { Deps } from '../app.ts';
import { all, one, run } from '../db.ts';
import { needOwner, HttpError } from '../auth.ts';
import { readInvoiceAI, aiAvailable } from '../ai.ts';
import { parseInvoiceText, matchProduct, normText } from '../../shared/calc.ts';
import type { InvoiceRead } from '../../shared/types.ts';

const MAX_B64 = 12 * 1024 * 1024 * 4 / 3;

export async function invoiceRoutes(app: FastifyInstance, { db, today }: Deps) {
  app.post('/api/invoice/read', { bodyLimit: 17 * 1024 * 1024 }, async (req): Promise<InvoiceRead> => {
    needOwner(req);
    const b = z.object({
      text: z.string().max(200_000).optional(),
      supplierId: z.string().max(40).optional(),
      file: z.object({ name: z.string().max(200), type: z.string().max(100), data: z.string().max(MAX_B64, 'That file is too large. Keep it under 12 MB.') }).optional(),
    }).parse(req.body);

    let text = b.text?.trim() || '';
    const file = b.file;
    const isBinary = !!file && (/^image\//.test(file.type) || file.type === 'application/pdf');
    if (file && !isBinary) text = Buffer.from(file.data, 'base64').toString('utf8').slice(0, 200_000);
    if (file && /^image\//.test(file.type) && !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new HttpError(400, 'Use a JPG, PNG or WEBP photo of the invoice.');
    if (!text && !isBinary) throw new HttpError(400, 'Paste the invoice lines first, or choose a file.');

    const prods = all(db, 'SELECT id, sku, name, unit FROM products WHERE active = 1') as { id: string; sku: string; name: string; unit: string }[];
    const bySku = new Map(prods.map((p) => [p.sku.toLowerCase(), p.id]));
    const live = new Set(prods.map((p) => p.id));
    const sups = all(db, 'SELECT id, name, gstin FROM suppliers WHERE active = 1') as { id: string; name: string; gstin: string }[];

    // which supplier is this? the one picked on screen, else a name or GSTIN printed on the bill
    const findSupplier = (name: string | null) => {
      if (b.supplierId && sups.some((s) => s.id === b.supplierId)) return b.supplierId;
      const hay = normText((name || '') + ' ' + text);
      const rawHay = (text || '').toUpperCase();
      return sups.find((s) => s.gstin && rawHay.includes(s.gstin))?.id
        ?? sups.find((s) => normText(s.name).length >= 4 && hay.includes(normText(s.name)))?.id ?? null;
    };
    const alias = (t: string, sid: string | null) => {
      const n = normText(t);
      const a = (sid && one(db, 'SELECT product_id FROM product_aliases WHERE norm = ? AND supplier_id = ?', n, sid)) || one(db, 'SELECT product_id FROM product_aliases WHERE norm = ? ORDER BY supplier_id = \'\' DESC LIMIT 1', n);
      return a && live.has(a.product_id) ? (a.product_id as string) : null;
    };
    const match = (t: string, sid: string | null, sku?: string | null) => alias(t, sid) || (sku && bySku.get(sku.toLowerCase())) || matchProduct(t, prods);

    const local = (): InvoiceRead => {
      const rows = parseInvoiceText(text);
      if (!rows.length) throw new HttpError(422, 'No product lines with quantities were found. Put one product per line with its quantity, for example: Teflon Tape 12 mm, 50');
      const sid = findSupplier(null);
      // "Invoice No: BCA-2412" first; a bare "Invoice ABC123" only when the code has a digit (not "TAX INVOICE Mysore")
      const inv = /(?:invoice|bill|inv)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-]{2,20})/i.exec(text)?.[1]
        ?? /(?:invoice|bill|inv)\s*[:\-]?\s*([A-Z0-9/\-]*\d[A-Z0-9/\-]*)/i.exec(text)?.[1]?.slice(0, 21) ?? null;
      return { supplier: sups.find((s) => s.id === sid)?.name ?? null, supplierId: sid, invoiceNo: inv, date: null, via: 'text',
        lines: rows.slice(0, 200).map((r) => ({ text: r.text.slice(0, 140), qty: r.qty, rate: r.rate, pid: match(r.text, sid) })) };
    };

    if (!aiAvailable()) {
      if (isBinary) throw new HttpError(422, 'Reading photos and PDFs is not switched on for this shop. Paste the invoice lines instead, one product per line.');
      return local();
    }
    // the AI reader is paid per use on the platform's key: a sensible daily cap per shop
    const capKey = 'ai_reads:' + today(), cap = Number(process.env.AI_READS_PER_DAY || 60);
    const used = Number(one(db, 'SELECT v FROM meta WHERE k = ?', capKey)?.v || 0);
    if (used >= cap) {
      if (text) return local();
      throw new HttpError(429, `This shop has read ${cap} invoice photos today, the daily limit. Paste the lines instead, or try again tomorrow.`);
    }
    run(db, "INSERT INTO meta (k, v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1", capKey);
    try {
      const r = await readInvoiceAI({ text: text || undefined, file: isBinary ? { type: file!.type, data: file!.data } : undefined }, prods);
      const sid = findSupplier(r.supplier);
      const lines = r.lines.filter((l) => l.text && l.qty > 0).slice(0, 200)
        .map((l) => ({ text: String(l.text).slice(0, 140), qty: l.qty, rate: l.rate && l.rate > 0 ? +l.rate.toFixed(2) : null, pid: match(l.text, sid, l.sku) }));
      if (!lines.length) throw new HttpError(422, 'No product lines could be read from this invoice. Try a clearer photo or paste the lines.');
      const date = r.date && /^\d{4}-\d\d-\d\d$/.test(r.date) && r.date <= today() ? r.date : null;
      const supName = sups.find((s) => s.id === sid)?.name ?? r.supplier?.slice(0, 60) ?? null;
      return { supplier: supName, supplierId: sid, invoiceNo: r.invoiceNo?.slice(0, 30) ?? null, date, lines, via: 'ai' };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      req.log.warn({ err: e }, 'invoice AI read failed');
      if (text) return local();
      if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, 'Too many invoices were read in a short time. Wait a minute and try again.');
      if (e instanceof Anthropic.AuthenticationError) throw new HttpError(503, 'The invoice reader is not set up correctly. Ask whoever runs the server to check the API key.');
      throw new HttpError(502, 'The invoice could not be read. Try a clearer photo or paste the lines.');
    }
  });
}
