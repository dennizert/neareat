import { Button } from '../Button';
import { Icon } from '../Icon';

/** Basit sayfalama (tasarım `admin-kullanicilar.html` alt satırı). `total` bilinmiyorsa `pages` verilir. */
export function Pager({ page, pageSize, total, pages, onPage }: { page: number; pageSize: number; total: number; pages?: number; onPage: (p: number) => void }) {
  const last = Math.max(1, pages ?? Math.ceil(total / pageSize));
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const nf = new Intl.NumberFormat('tr-TR');
  return (
    <nav className="row-between section" aria-label="Sayfalama">
      <span className="subtle">{nf.format(from)}-{nf.format(to)} / {nf.format(total)}</span>
      <div className="row">
        <Button variant="secondary" iconOnly aria-label="Önceki sayfa" disabled={page <= 1} onClick={() => onPage(page - 1)}><Icon name="chev-l" /></Button>
        <span className="subtle num" aria-current="page">{page} / {last}</span>
        <Button variant="secondary" iconOnly aria-label="Sonraki sayfa" disabled={page >= last} onClick={() => onPage(page + 1)}><Icon name="chev-r" /></Button>
      </div>
    </nav>
  );
}

/** URL'deki sayfa parametresi (≥1 tam sayı). */
export function pageParam(v: string | null): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}
