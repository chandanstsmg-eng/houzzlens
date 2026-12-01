/* Fills an EMPTY database with a believable hardware shop: products, staff and 45 days of history.
   Usage: npm run seed:demo            (refuses if the shop is already set up)
          npm run seed:demo -- --reset  (deletes data/galla.db first: demo machines only!) */
import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb, one, run, tx, uid, toM, nextNo, dayKey, addDays } from '../server/db.ts';
import { hashSecret } from '../server/auth.ts';
import { calcBill, EXP_CATS } from '../shared/calc.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const DATA = resolve(process.env.DATA_DIR || 'data'), FILE = join(DATA, 'galla.db');
if (process.argv.includes('--reset')) for (const f of [FILE, FILE + '-wal', FILE + '-shm']) rmSync(f, { force: true });
const db = openDb(FILE);
if (one(db, 'SELECT 1 FROM settings')) { console.error('This shop is already set up. Use --reset to start again with demo data (this deletes everything).'); process.exit(1); }

const TZ = 'Asia/Kolkata';
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

const OWNER_PW = process.env.DEMO_PASSWORD || 'galla-demo-2026';
const staff = [
  { id: uid('s'), name: 'Ravi Kumar', role: 'owner', pin: '1234' },
  { id: uid('s'), name: 'Meena', role: 'cashier', pin: '1111' },
  { id: uid('s'), name: 'Suresh', role: 'cashier', pin: '2222' },
];

// [sku, name, category, unit, cost (₹ before GST), price (₹ incl GST), gst, hsn, min, rack, opening stock]
const P: [string, string, string, string, number, number, number, string, number, string, number][] = [
  ['AN-SW6', 'Anchor Roma Switch 6A', 'Electrical', 'pcs', 31, 45, 18, '8536', 50, 'E1', 240],
  ['AN-SW16', 'Anchor Roma Switch 16A', 'Electrical', 'pcs', 58, 85, 18, '8536', 30, 'E1', 120],
  ['AN-SK6', 'Anchor Roma Socket 6A 3-pin', 'Electrical', 'pcs', 52, 78, 18, '8536', 30, 'E1', 110],
  ['FN-W1', 'Finolex FR Wire 1 sq mm 90 m', 'Electrical', 'roll', 1050, 1490, 18, '8544', 4, 'E3', 14],
  ['FN-W15', 'Finolex FR Wire 1.5 sq mm 90 m', 'Electrical', 'roll', 1385, 1890, 18, '8544', 4, 'E3', 12],
  ['FN-W25', 'Finolex FR Wire 2.5 sq mm 90 m', 'Electrical', 'roll', 2240, 3050, 18, '8544', 3, 'E3', 8],
  ['HV-MCB16', 'Havells MCB 16A Single Pole', 'Electrical', 'pcs', 145, 215, 18, '8536', 15, 'E2', 60],
  ['HV-MCB32', 'Havells MCB 32A Double Pole', 'Electrical', 'pcs', 420, 610, 18, '8536', 8, 'E2', 25],
  ['PH-LED9', 'Philips LED Bulb 9W', 'Electrical', 'pcs', 62, 99, 12, '8539', 40, 'E4', 180],
  ['PH-TL20', 'Philips LED Batten 20W', 'Electrical', 'pcs', 215, 340, 12, '8539', 12, 'E4', 40],
  ['IT-TAPE', 'Insulation Tape Black 18 m', 'Electrical', 'pcs', 12, 20, 18, '3919', 60, 'E1', 300],
  ['AS-PIPE1', 'Astral CPVC Pipe 1 inch 3 m', 'Plumbing', 'pcs', 310, 445, 18, '3917', 15, 'P1', 70],
  ['AS-PIPE34', 'Astral CPVC Pipe 3/4 inch 3 m', 'Plumbing', 'pcs', 205, 295, 18, '3917', 20, 'P1', 90],
  ['AS-ELB1', 'Astral CPVC Elbow 1 inch', 'Plumbing', 'pcs', 18, 28, 18, '3917', 80, 'P2', 400],
  ['AS-TEE1', 'Astral CPVC Tee 1 inch', 'Plumbing', 'pcs', 24, 36, 18, '3917', 60, 'P2', 260],
  ['SP-PVC4', 'Supreme PVC Pipe 4 inch 6 m', 'Plumbing', 'pcs', 780, 1090, 18, '3917', 6, 'P1', 22],
  ['TT-12', 'Teflon Tape 12 mm', 'Plumbing', 'pcs', 8, 15, 18, '3919', 100, 'P3', 500],
  ['JQ-TAP', 'Jaquar Bib Tap Brass', 'Plumbing', 'pcs', 640, 920, 18, '8481', 6, 'P4', 20],
  ['CR-TAP', 'Cera Pillar Tap Chrome', 'Plumbing', 'pcs', 520, 760, 18, '8481', 6, 'P4', 18],
  ['MS-SOL', 'M-Seal Epoxy 100 g', 'Plumbing', 'pcs', 48, 70, 18, '3506', 40, 'P3', 150],
  ['UT-CEM', 'UltraTech Cement OPC 53 50 kg', 'Building', 'bag', 330, 410, 28, '2523', 40, 'Yard', 160],
  ['AC-CEM', 'ACC Cement PPC 50 kg', 'Building', 'bag', 315, 395, 28, '2523', 40, 'Yard', 140],
  ['TMT-8', 'TATA Tiscon TMT Bar 8 mm', 'Building', 'kg', 62, 78, 18, '7214', 300, 'Yard', 1200],
  ['TMT-12', 'TATA Tiscon TMT Bar 12 mm', 'Building', 'kg', 60, 76, 18, '7214', 300, 'Yard', 1500],
  ['BW-WIRE', 'Binding Wire 18 gauge', 'Building', 'kg', 72, 95, 18, '7217', 25, 'B1', 90],
  ['DR-WP', 'Dr. Fixit LW+ 1 ltr', 'Building', 'ltr', 158, 220, 18, '3824', 15, 'B2', 50],
  ['AP-PRIM', 'Asian Paints Primer 4 ltr', 'Paints', 'pcs', 610, 860, 18, '3209', 8, 'C1', 26],
  ['AP-TRAC', 'Asian Paints Tractor Emulsion White 10 ltr', 'Paints', 'pcs', 1820, 2490, 18, '3209', 5, 'C1', 15],
  ['AP-APX', 'Asian Paints Apex Exterior 4 ltr', 'Paints', 'pcs', 1240, 1720, 18, '3209', 5, 'C1', 14],
  ['BR-ENM', 'Berger Luxol Enamel 1 ltr', 'Paints', 'pcs', 285, 399, 18, '3208', 12, 'C2', 40],
  ['BR-BRSH2', 'Paint Brush 2 inch', 'Paints', 'pcs', 38, 60, 18, '9603', 30, 'C3', 120],
  ['BR-ROLL9', 'Paint Roller 9 inch', 'Paints', 'pcs', 115, 175, 18, '9603', 12, 'C3', 45],
  ['PT-THIN', 'Paint Thinner 1 ltr', 'Paints', 'ltr', 82, 120, 18, '3814', 15, 'C2', 60],
  ['WP-PUTTY', 'Birla Wall Putty 40 kg', 'Paints', 'bag', 610, 820, 18, '3214', 10, 'Yard', 35],
  ['SC-SCRDR', 'Taparia Screwdriver Set 6 pc', 'Tools', 'set', 260, 380, 18, '8205', 6, 'T1', 22],
  ['SC-PLIER', 'Taparia Combination Plier 8 inch', 'Tools', 'pcs', 245, 350, 18, '8203', 6, 'T1', 20],
  ['ST-HAMM', 'Stanley Claw Hammer 450 g', 'Tools', 'pcs', 330, 480, 18, '8205', 5, 'T1', 16],
  ['ST-TAPE5', 'Stanley Measuring Tape 5 m', 'Tools', 'pcs', 145, 220, 18, '9017', 10, 'T2', 40],
  ['BS-DRILL', 'Bosch GSB 500 Impact Drill', 'Tools', 'pcs', 2550, 3490, 18, '8467', 2, 'T3', 6],
  ['BS-BIT6', 'Bosch Masonry Drill Bit 6 mm', 'Tools', 'pcs', 48, 75, 18, '8207', 20, 'T2', 80],
  ['HS-BLADE', 'Hacksaw Blade 12 inch', 'Tools', 'pcs', 14, 25, 18, '8202', 50, 'T2', 200],
  ['SP-SPAN', 'Spanner Set 8 pc', 'Tools', 'set', 380, 540, 18, '8204', 4, 'T1', 12],
  ['FX-SCR1', 'Wood Screw 1 inch (100 pcs)', 'Fasteners', 'box', 55, 85, 18, '7318', 20, 'F1', 90],
  ['FX-SCR2', 'Wood Screw 2 inch (100 pcs)', 'Fasteners', 'box', 85, 125, 18, '7318', 15, 'F1', 70],
  ['FX-NAIL3', 'Wire Nails 3 inch', 'Fasteners', 'kg', 82, 110, 18, '7317', 20, 'F2', 80],
  ['FX-RAWL', 'Rawl Plug 6 mm (100 pcs)', 'Fasteners', 'pkt', 32, 50, 18, '3926', 30, 'F1', 140],
  ['FX-ANCH', 'Anchor Fastener 10 mm', 'Fasteners', 'pcs', 9, 15, 18, '7318', 100, 'F1', 600],
  ['FX-HING', 'Butt Hinge 4 inch SS (pair)', 'Hardware', 'set', 72, 110, 18, '8302', 20, 'H1', 90],
  ['FX-TOWB', 'Tower Bolt 6 inch SS', 'Hardware', 'pcs', 58, 90, 18, '8302', 15, 'H1', 60],
  ['GD-LOCK', 'Godrej Padlock 50 mm', 'Hardware', 'pcs', 320, 460, 18, '8301', 6, 'H2', 24],
  ['GD-MORT', 'Godrej Mortise Lock Set', 'Hardware', 'set', 1350, 1890, 18, '8301', 3, 'H2', 9],
  ['HD-HAND', 'Door Handle SS 8 inch', 'Hardware', 'pcs', 145, 220, 18, '8302', 10, 'H1', 40],
  ['FV-ADH', 'Fevicol SH 1 kg', 'Adhesives', 'kg', 255, 340, 18, '3506', 12, 'A1', 45],
  ['FV-KWIK', 'Fevikwik 3 g', 'Adhesives', 'pcs', 7, 10, 18, '3506', 100, 'A1', 400],
  ['SL-SIL', 'Silicone Sealant 300 ml', 'Adhesives', 'pcs', 145, 210, 18, '3214', 12, 'A1', 50],
  ['SF-GLOV', 'Safety Gloves Cotton (pair)', 'Safety', 'set', 22, 40, 12, '6116', 30, 'S1', 150],
  ['SF-HELM', 'Safety Helmet ISI', 'Safety', 'pcs', 165, 250, 18, '6506', 6, 'S1', 20],
  ['GN-ROPE', 'Nylon Rope 10 mm', 'General', 'm', 9, 15, 12, '5607', 100, 'G1', 600],
  ['GN-WHEEL', 'Wheelbarrow Heavy Duty', 'General', 'pcs', 2650, 3550, 18, '8716', 2, 'Yard', 5],
  ['GN-BUCK', 'Plastic Bucket 16 ltr', 'General', 'pcs', 95, 145, 18, '3924', 10, 'G2', 40],
];

const SUPPLIERS = ['Sri Lakshmi Electricals', 'Karnataka Pipes & Fittings', 'Bharath Cement Agencies', 'Asian Paints Distributor', 'Vinayaka Tools'];
const supplierFor = (cat: string) => ({ Electrical: SUPPLIERS[0], Plumbing: SUPPLIERS[1], Building: SUPPLIERS[2], Paints: SUPPLIERS[3] } as Record<string, string>)[cat] || SUPPLIERS[4];

const now = Date.now();
const todayKey = dayKey(now, TZ);
const start = addDays(todayKey, -45);
/** a timestamp on a shop day at a given local hour (IST is UTC+5:30) */
const tsOn = (day: string, hour: number, min: number) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00+05:30`);

tx(db, () => {
  run(db, `INSERT INTO settings (id, name, addr, phone, gstin, prefix, footer, tz, paper, owner_pw, created_at) VALUES (1, ?, ?, ?, ?, 'SLH', ?, ?, 'a5', ?, ?)`,
    'Sri Lakshmi Hardware & Paints', '14, Old Market Road, Chamrajpet, Bengaluru 560018', '080 2661 4433', '29AAKFS4821M1Z7',
    'Goods once sold are exchanged within 7 days with the bill. Thank you, visit again.', TZ, hashSecret(OWNER_PW), tsOn(start, 9, 0));
  for (const s of staff) run(db, 'INSERT INTO staff (id, name, role, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)', s.id, s.name, s.role, hashSecret(s.pin), tsOn(start, 9, 0));
});

const prods = P.map(([sku, name, cat, unit, cost, price, gst, hsn, min, rack, open]) => ({ id: uid('p'), sku, name, cat, unit, cost: cost * 100, price: price * 100, gst, hsn, min, rack, stock: toM(open) }));
tx(db, () => {
  const ts = tsOn(start, 9, 30);
  for (const p of prods) {
    run(db, `INSERT INTO products (id, sku, name, cat, unit, cost, price, gst, hsn, min_m, rack, stock_m, open_m, active, day, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      p.id, p.sku, p.name, p.cat, p.unit, p.cost, p.price, p.gst, p.hsn, toM(p.min), p.rack, p.stock, p.stock, start, ts, staff[0].name, ts);
    run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Opening stock', ?, '', ?)`, ts, start, p.id, p.name, p.unit, p.stock, staff[0].name);
  }
});

const move = (ts: number, p: typeof prods[0], type: string, q: number, ref: string, by: string) =>
  run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, ts, dayKey(ts, TZ), p.id, p.name, p.unit, type, q, ref, by);

const CUSTOMERS = ['', '', '', '', 'Kumar', 'Prakash Constructions', 'Anil', 'Lakshmi Builders', 'Venkatesh', 'Rahul Electricals', 'Mohan', 'Shivu'];
let bills = 0, returns = 0;
const sales: { id: string; no: string; lines: { i: number; p: typeof prods[0]; q: number; net: number; gst: number; cost: number }[] }[] = [];

for (let d = start; d <= todayKey; d = addDays(d, 1)) {
  const dow = new Date(d + 'T12:00:00+05:30').getDay();
  if (dow === 0 && rnd() < 0.7) continue;                         // mostly closed on Sundays
  const isToday = d === todayKey;
  const nowHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  tx(db, () => {
    // weekly deliveries: restock whatever is under its minimum
    if (dow === 2 || dow === 5) {
      const bySup: Record<string, typeof prods> = {};
      prods.filter((p) => p.stock <= toM(p.min) * 1.5).forEach((p) => (bySup[supplierFor(p.cat)] ||= []).push(p));
      for (const [sup, list] of Object.entries(bySup)) {
        const ts = tsOn(d, 10, 15), id = uid('g'), no = nextNo(db, 'stockin', 'GRN');
        const lines = list.map((p) => ({ p, q: toM(Math.max(p.min * 3, Math.ceil(p.min * 3 - p.stock / 1000))) }));
        const total = lines.reduce((a, l) => a + Math.round((l.q / 1000) * l.p.cost), 0);
        run(db, `INSERT INTO stock_in (id, no, day, ts, supplier, inv, total, src, staff_id, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`, id, no, d, ts, sup, 'INV/' + (1000 + Math.floor(rnd() * 8000)), total, staff[0].id, staff[0].name);
        lines.forEach((l, i) => {
          run(db, `INSERT INTO stock_in_lines (stock_in_id, i, product_id, name, unit, q_m, cost) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, i, l.p.id, l.p.name, l.p.unit, l.q, l.p.cost);
          l.p.stock += l.q; run(db, 'UPDATE products SET stock_m = ? WHERE id = ?', l.p.stock, l.p.id);
          move(ts, l.p, 'Received', l.q, no + ' · ' + sup, staff[0].name);
        });
      }
    }
    const n = Math.floor(9 + rnd() * 14 * (dow === 6 ? 1.4 : 1));
    for (let b = 0; b < n; b++) {
      const hour = 9 + Math.floor(rnd() * 12), min = Math.floor(rnd() * 60);
      if (isToday && hour >= nowHour) continue;
      const ts = tsOn(d, hour, min), cashier = rnd() < 0.15 ? staff[0] : pick(staff.slice(1));
      const k = 1 + Math.floor(rnd() * 4), chosen = new Set<typeof prods[0]>();
      while (chosen.size < k) chosen.add(pick(prods));
      const lines = [...chosen].map((p) => {
        const big = ['kg', 'm'].includes(p.unit) ? 5 + Math.floor(rnd() * 40) : p.price > 100000 ? 1 : 1 + Math.floor(rnd() * (p.price < 5000 ? 10 : 3));
        return { p, q: Math.min(big, Math.floor(p.stock / 1000)) };
      }).filter((l) => l.q > 0);
      if (!lines.length) continue;
      const disc = rnd() < 0.2 ? Math.floor(rnd() * 5) * 10 : 0;
      const k2 = calcBill(lines.map((l) => ({ q: l.q, r: l.p.price, g: l.p.gst })), 'amt', disc);
      const r = rnd(), mode = r < 0.45 ? 'cash' : r < 0.85 ? 'upi' : r < 0.95 ? 'card' : 'split';
      const pay = { cash: 0, upi: 0, card: 0 };
      if (mode === 'split') { pay.cash = Math.round(k2.total / 200) * 100; pay.upi = k2.total - pay.cash; } else (pay as any)[mode] = k2.total;
      const id = uid('b'), no = nextNo(db, 'sales', 'SLH'), cust = pick(CUSTOMERS);
      run(db, `INSERT INTO sales (id, no, day, ts, staff_id, staff_name, sub, disc, round, total, taxable, tax, pay_mode, pay_cash, pay_upi, pay_card, cust_name, cust_phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, no, d, ts, cashier.id, cashier.name, k2.sub, k2.disc, k2.round, k2.total, k2.taxable, k2.tax, mode, pay.cash, pay.upi, pay.card, cust, cust ? '98' + Math.floor(10000000 + rnd() * 89999999) : '');
      const sl = lines.map((l, i) => {
        run(db, `INSERT INTO sale_lines (sale_id, i, product_id, name, unit, hsn, q_m, rate, gst, net, tx, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, i, l.p.id, l.p.name, l.p.unit, l.p.hsn, toM(l.q), l.p.price, l.p.gst, k2.lines[i].net, k2.lines[i].tx, l.p.cost);
        l.p.stock -= toM(l.q); run(db, 'UPDATE products SET stock_m = ? WHERE id = ?', l.p.stock, l.p.id);
        move(ts, l.p, 'Sold', -toM(l.q), no, cashier.name);
        return { i, p: l.p, q: l.q, net: k2.lines[i].net, gst: l.p.gst, cost: l.p.cost };
      });
      sales.push({ id, no, lines: sl });
      bills++;
      // now and then a customer brings one item back the next day
      if (rnd() < 0.03 && d < todayKey) {
        const l = sl[0], rq = Math.min(1, l.q), amt = Math.round((l.net * rq) / l.q), total = Math.round(amt / 100) * 100;
        const rts = tsOn(addDays(d, 1), 11, 20), rid = uid('r'), rno = nextNo(db, 'returns', 'RN');
        run(db, `INSERT INTO returns (id, no, day, ts, staff_id, staff_name, sale_id, sale_no, round, total, mode, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cash', ?)`, rid, rno, addDays(d, 1), rts, cashier.id, cashier.name, id, no, total - amt, total, pick(['Wrong size', 'Not needed', 'Damaged or defective']));
        run(db, `INSERT INTO return_lines (return_id, i, product_id, name, unit, q_m, amt, tx, gst, cost, restock) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`, rid, l.i, l.p.id, l.p.name, l.p.unit, toM(rq), amt, Math.round((amt * 100) / (100 + l.gst)), l.gst, l.cost);
        l.p.stock += toM(rq); run(db, 'UPDATE products SET stock_m = ? WHERE id = ?', l.p.stock, l.p.id);
        move(rts, l.p, 'Returned', toM(rq), `${rno} for ${no}`, cashier.name);
        returns++;
      }
    }
    // running costs
    const add = (cat: string, amt: number, note: string, mode: 'cash' | 'upi') =>
      run(db, 'INSERT INTO expenses (id, day, ts, cat, amt, note, mode, staff_id, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', uid('e'), d, tsOn(d, 18, 30), cat, amt * 100, note, mode, staff[0].id, staff[0].name);
    if (d.endsWith('-01')) { add('Rent', 35000, 'Shop rent', 'upi'); add('Salaries', 28000, 'Meena and Suresh', 'upi'); }
    if (d.endsWith('-05')) add('Electricity', 3200 + Math.floor(rnd() * 900), 'BESCOM bill', 'upi');
    if (rnd() < 0.8) add('Tea & refreshments', 60 + Math.floor(rnd() * 80), '', 'cash');
    if (rnd() < 0.25) add('Transport', 300 + Math.floor(rnd() * 700), 'Auto for delivery', 'cash');
    if (rnd() < 0.15) add('Loading & unloading', 200 + Math.floor(rnd() * 400), 'Cement unloading', 'cash');
    if (rnd() < 0.05) add(pick(EXP_CATS.slice(6)), 150 + Math.floor(rnd() * 600), '', 'cash');
  });
}

db.close();
console.log(`
Demo shop ready: ${prods.length} products, ${bills} bills, ${returns} returns over 45 days.

  Owner password (to connect a counter): ${OWNER_PW}
  PINs:  ${staff.map((s) => `${s.name} (${s.role}) ${s.pin}`).join(',  ')}
`);
