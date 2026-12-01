import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import Anthropic from '@anthropic-ai/sdk';
import type { Deps } from '../app.ts';
import { all } from '../db.ts';
import { needOwner, HttpError } from '../auth.ts';
import { readInvoiceAI, aiAvailable } from '../ai.ts';
import { parseInvoiceText, matchProduct } from '../../shared/calc.ts';
import type { InvoiceRead } from '../../shared/types.ts';

const MAX_B64 = 12 * 1024 * 1024 * 4 / 3;

export async function invoiceRoutes(app: FastifyInstance, { db, today }: Deps) {
  app.post('/api/invoice/read', async (req): Promise<InvoiceRead> => {
    needOwner(req);
    const b = z.object({
      text: z.string().max(200_000).optional(),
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
    const match = (t: string, sku?: string | null) => (sku && bySku.get(sku.toLowerCase())) || matchProduct(t, prods);

    const local = (): InvoiceRead => {
      const rows = parseInvoiceText(text);
      if (!rows.length) throw new HttpError(422, 'No product lines with quantities were found. Put one product per line with its quantity, for example: Teflon Tape 12 mm, 50');
      return { supplier: null, invoiceNo: null, date: null, via: 'text', lines: rows.slice(0, 200).map((r) => ({ text: r.text.slice(0, 140), qty: r.qty, rate: r.rate, pid: match(r.text) })) };
    };

    if (!aiAvailable()) {
      if (isBinary) throw new HttpError(422, 'Reading photos and PDFs is not switched on for this shop. Paste the invoice lines instead, one product per line.');
      return local();
    }
    try {
      const r = await readInvoiceAI({ text: text || undefined, file: isBinary ? { type: file!.type, data: file!.data } : undefined }, prods);
      const lines = r.lines.filter((l) => l.text && l.qty > 0).slice(0, 200)
        .map((l) => ({ text: String(l.text).slice(0, 140), qty: l.qty, rate: l.rate && l.rate > 0 ? +l.rate.toFixed(2) : null, pid: match(l.text, l.sku) }));
      if (!lines.length) throw new HttpError(422, 'No product lines could be read from this invoice. Try a clearer photo or paste the lines.');
      const date = r.date && /^\d{4}-\d\d-\d\d$/.test(r.date) && r.date <= today() ? r.date : null;
      return { supplier: r.supplier?.slice(0, 60) ?? null, invoiceNo: r.invoiceNo?.slice(0, 30) ?? null, date, lines, via: 'ai' };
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
