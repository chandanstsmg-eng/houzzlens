import { useMemo, useState, useRef, useEffect } from 'react';
import { fmt, qf } from '../format.ts';
import type { Product } from '../../../shared/types.ts';
import { Icon } from '../icons.tsx';

export function searchProds(list: Product[], q: string) {
  const t = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!t.length) return [];
  const ql = q.trim().toLowerCase();
  return list.filter((p) => p.active && t.every((w) => (p.name + ' ' + p.sku + ' ' + p.cat).toLowerCase().includes(w)))
    .sort((a, b) => Number(b.sku.toLowerCase() === ql) - Number(a.sku.toLowerCase() === ql) || a.name.localeCompare(b.name))
    .slice(0, 8);
}

/** Type-ahead product search. Works with barcode scanners (they type the code and press Enter). */
export function Picker({ products, onPick, placeholder, id, forBill }: { products: Product[]; onPick: (p: Product) => void; placeholder: string; id: string; forBill?: boolean }) {
  const [q, setQ] = useState(''), [hi, setHi] = useState(0);
  const res = useMemo(() => searchProds(products, q), [products, q]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const out = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setQ(''); };
    document.addEventListener('mousedown', out);
    return () => document.removeEventListener('mousedown', out);
  }, []);
  const pick = (p: Product | undefined) => {
    if (!p) return;
    if (forBill && p.stock <= 0) return;
    onPick(p); setQ(''); setHi(0);
  };
  return (
    <div className="pick search" ref={box}>
      <Icon name="search" size={16} />
      <input
        className="inp" id={id} value={q} placeholder={placeholder} autoComplete="off" aria-label={placeholder}
        role="combobox" aria-expanded={!!q.trim()} aria-controls={id + '-dd'}
        onChange={(e) => { setQ(e.target.value); setHi(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (res.length) setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : res.length - 1)) % res.length); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(res[hi]); }
          else if (e.key === 'Escape') { if (q) { e.stopPropagation(); setQ(''); } }
        }}
      />
      {q.trim() && (
        <div className="dd" id={id + '-dd'} role="listbox">
          {res.length ? res.map((p, i) => (
            <button key={p.id} type="button" role="option" aria-selected={i === hi} className={i === hi ? 'hi' : ''} disabled={forBill && p.stock <= 0} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
              <span><b style={{ fontWeight: 500 }}>{p.name}</b><span className="small muted" style={{ display: 'block' }}><span className="code">{p.sku}</span> · rack {p.rack || 'not set'}</span></span>
              <span className={'small' + (p.stock <= 0 ? '' : ' muted')} style={p.stock <= 0 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{p.stock <= 0 ? 'Out of stock' : `${qf(p.stock)} ${p.unit} in stock`}</span>
              <b className="num">{forBill ? fmt(p.price) : fmt(p.cost ?? 0)}</b>
            </button>
          )) : <div className="empty">No product matches “{q}”. Check the spelling or the code.</div>}
        </div>
      )}
    </div>
  );
}
