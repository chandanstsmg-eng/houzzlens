import { describe, it, expect } from 'vitest';
import { calcBill, rateSplit, inWords, parseInvoiceText, matchProduct, refundFor, priceFor, marginOf, normPhone } from '../shared/calc.ts';

describe('calcBill', () => {
  it('spreads a discount so line discounts add up exactly', () => {
    const k = calcBill([{ q: 3, r: 333, g: 18 }, { q: 1, r: 1001, g: 5 }, { q: 7, r: 19, g: 0 }], 'amt', 3.33);
    expect(k.lines.reduce((a, l) => a + l.disc, 0)).toBe(333);
    expect(k.lines.reduce((a, l) => a + l.net, 0)).toBe(k.netSum);
    expect(k.total).toBe(Math.round(k.netSum / 100) * 100);
    expect(k.round).toBe(k.total - k.netSum);
  });
  it('percent discount is capped at 100 and never exceeds the bill', () => {
    expect(calcBill([{ q: 1, r: 5000, g: 18 }], 'pct', 150).total).toBe(0);
    expect(calcBill([{ q: 1, r: 5000, g: 18 }], 'amt', 999).disc).toBe(5000);
  });
  it('GST is taken out of the GST-inclusive price', () => {
    const k = calcBill([{ q: 1, r: 11800, g: 18 }], 'amt', 0);
    expect(k.taxable).toBe(10000);
    expect(k.tax).toBe(1800);
  });
  it('exchange credit reduces what is payable', () => {
    expect(calcBill([{ q: 1, r: 10000, g: 18 }], 'amt', 0, 4000).payable).toBe(6000);
  });
});

describe('normPhone', () => {
  it('accepts the ways people write a mobile number and keeps the 10 digits', () => {
    for (const s of ['9845012345', '98450 12345', '+91 98450 12345', '91-98450-12345', '09845012345']) expect(normPhone(s), s).toBe('9845012345');
  });
  it('rejects anything that is not 10 digits', () => {
    for (const s of ['', '98450', '98450123456', '984501234567', '98450abcde', '+1 98450 12345']) expect(normPhone(s), s).toBeNull();
  });
});

describe('helpers', () => {
  it('splits GST into CGST and SGST without losing a paisa', () => {
    const [r] = rateSplit([{ g: 18, tx: 10000, net: 11801 }]);
    expect(r.cgst + r.sgst).toBe(1801);
  });
  it('writes amounts in Indian words', () => {
    expect(inWords(12345600)).toBe('Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six only');
    expect(inWords(105)).toBe('Rupees One and Five Paise only');
    expect(inWords(0)).toBe('Zero rupees');
  });
  it('the last part of a return refunds exactly the remainder', () => {
    const a = refundFor(1000, 3, 0, 0, 1), b = refundFor(1000, 3, 1, a, 1), c = refundFor(1000, 3, 2, a + b, 1);
    expect(a + b + c).toBe(1000);
  });
  it('reads invoice text with a header row', () => {
    const rows = parseInvoiceText('Item\tQty\tRate\nTeflon Tape 12 mm\t50\t8.5\nCGST\t9%\t');
    expect(rows).toEqual([{ text: 'Teflon Tape 12 mm', qty: 50, rate: 8.5 }]);
  });
  it('reads messy OCR lines: serial number, HSN and amount around the item', () => {
    const rows = parseInvoiceText([
      'SRI LAKSHMI ELECTRICALS  GSTIN 29AAPFS1234K1Z3',
      'Sl Description HSN Qty Rate Amount',
      '1 Anchor Roma Switch 6A 8536 100 Pcs 31.00 3100.00',
      '2 Finolex FR Wire 1.5 sq mm 90 m 8544 6 Roll 1385.00 8310.00',
      '3 Teflon Tape 12 mm 3919 50 8.00 400.00',
      'CGST 9% 1062.90',
      'Grand Total 13935.80',
    ].join('\n'));
    expect(rows).toEqual([
      { text: 'Anchor Roma Switch 6A', qty: 100, rate: 31 },
      { text: 'Finolex FR Wire 1.5 sq mm 90 m', qty: 6, rate: 1385 },
      { text: 'Teflon Tape 12 mm', qty: 50, rate: 8 },
    ]);
  });
  it('suggests tidy prices from cost, GST and margin', () => {
    expect(priceFor(3100, 18, 30)).toBe(4800);        // ₹31 +30% +18% = ₹47.55 -> ₹48
    expect(priceFor(138500, 18, 25)).toBe(205000);    // ₹2,042.88 -> next ₹10 step above ₹1,000
    expect(Math.round(marginOf(11800, 8000, 18))).toBe(20);
  });
  it('forgives OCR slips but not a wrong size', () => {
    const ps = [{ id: 'a', sku: 'X', name: 'Anchor Roma Switch 6A' }, { id: 'b', sku: 'Y', name: 'Anchor Roma Switch 16A' }];
    expect(matchProduct('Anchor Roma Swltch 6 A', ps)).toBe('a');
    expect(matchProduct('Anchor Roma Switch 16A', ps)).toBe('b');
    expect(matchProduct('Anchor Roma Switch 25A', ps)).toBeNull();
  });
  it('matches by code first, then by words', () => {
    const ps = [{ id: 'a', sku: 'TT12', name: 'Teflon Tape 12 mm' }, { id: 'b', sku: 'X1', name: 'PVC Pipe 1 inch' }];
    expect(matchProduct('tape TT12 roll', ps)).toBe('a');
    expect(matchProduct('PVC pipe 1 inch', ps)).toBe('b');
    expect(matchProduct('Something else', ps)).toBeNull();
  });
});

describe('supplier bill read from a PDF, Indian amounts with commas', () => {
  it('reads quantity and rate, not the tail of "18,250.00", and skips the totals', () => {
    const rows = parseInvoiceText([
      'Bharath Cement Agencies TAX INVOICE',
      'Item HSN Qty Unit Rate GST % Amount',
      'UltraTech Cement OPC 53 50 kg 2523 50 bag 365.00 28 18,250.00',
      'ACC Cement PPC 50 kg 2523 40 bag 345.00 28 13,800.00',
      'TATA Tiscon TMT Bar 12 mm 7214 500 kg 66.00 18 33,000.00',
      'TATA Tiscon TMT Bar 8 mm 7214 300 kg 67.50 18 20,250.00',
      'Binding Wire 18 gauge 7217 25 kg 80.00 18 2,000.00',
      'Dr. Fixit LW+ 1 ltr 3824 24 ltr 172.22 18 4,133.28',
      'Ambuja Cement PPC 50 kg 2523 30 bag 350.00 28 10,500.00',
      'Taxable value 1,01,933.28',
      'CGST 11,301.50',
      'Grand Total Rs. 1,24,536.00',
    ].join('\n'));
    expect(rows.map((r) => [r.text, r.qty, r.rate])).toEqual([
      ['UltraTech Cement OPC 53 50 kg', 50, 365],
      ['ACC Cement PPC 50 kg', 40, 345],
      ['TATA Tiscon TMT Bar 12 mm', 500, 66],
      ['TATA Tiscon TMT Bar 8 mm', 300, 67.5],
      ['Binding Wire 18 gauge', 25, 80],
      ['Dr. Fixit LW+ 1 ltr', 24, 172.22],
      ['Ambuja Cement PPC 50 kg', 30, 350],
    ]);
  });
});

describe('matching a bill line to the right brand', () => {
  const ps = [
    { id: 'acc', sku: 'AC-CEM', name: 'ACC Cement PPC 50 kg' },
    { id: 'ut', sku: 'UT-CEM', name: 'UltraTech Cement OPC 53 50 kg' },
    { id: 'fev', sku: 'FV-1', name: 'Pidilite Fevicol SH 1 kg' },
  ];
  it('does not take one brand for another with the same words', () => {
    expect(matchProduct('Ambuja Cement PPC 50 kg', ps)).toBeNull();
    expect(matchProduct('ACC Cement PPC 50 kg', ps)).toBe('acc');
    expect(matchProduct('Ultratech OPC 53 Cement 50kg', ps)).toBe('ut');
  });
  it('still matches when the supplier leaves out the maker name', () => {
    expect(matchProduct('Fevicol SH 1 kg', ps)).toBe('fev');
  });
  it('skips the bill-to address line', () => {
    expect(parseInvoiceText('Bill to: Sri Lakshmi Hardware, Chamrajpet, Bengaluru 560018\nACC Cement PPC 50 kg 2523 40 bag 345.00 28 13,800.00').map((r) => r.text)).toEqual(['ACC Cement PPC 50 kg']);
  });
});
