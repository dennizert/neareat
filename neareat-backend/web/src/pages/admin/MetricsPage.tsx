import { useState, type ReactNode } from 'react';
import { PageHeader } from '../../components/AuthLayout';
import { Alert, ErrorState, SkeletonBlock, StatusBadge } from '../../components/Feedback';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { DataTable } from '../../components/DataTable';
import { getFunnelSummary, getMetrics, getStats, runJob } from '../../api/admin';
import { getErrorBody, getErrorMessage } from '../../api/client';
import { useAsync } from '../../hooks/useAsync';
import { toast } from '../../store/toastStore';
import { formatDecimal } from '../../utils/format';
import type { AdminJob, AdminMetrics, ExternalProviderUsage, MetricBreach } from '../../types/admin';

const nf = new Intl.NumberFormat('tr-TR');
const n = (v: number | null | undefined) => (v == null ? '—' : nf.format(v));
const pct = (v: number | null | undefined, digits = 1) => (v == null ? '—' : `%${formatDecimal(v * 100, digits)}`);
const usd = (v: number) => `${formatDecimal(v, 2)} $`;

/** `services/metrics.evaluateAlarms` metrik adları → Türkçe. */
export const ALARM_LABELS: Record<string, string> = {
  errorRate: 'Hata oranı',
  eventLoopLagP95Ms: 'Event loop gecikmesi (p95)',
  aiDailyUsd: 'Anthropic günlük maliyeti',
  googleDailyUsd: 'Google günlük maliyeti',
};
const PROVIDER_LABELS: Record<string, string> = { anthropic: 'Anthropic', google: 'Google Places' };
const PROVIDER_ALARM: Record<string, string> = { anthropic: 'aiDailyUsd', google: 'googleDailyUsd' };

export function formatBreach(b: MetricBreach): string {
  const label = ALARM_LABELS[b.metric] ?? b.metric;
  if (b.metric === 'errorRate') return `${label}: ${pct(b.value, 2)} / eşik ${pct(b.threshold, 0)}`;
  if (b.metric.endsWith('Usd')) return `${label}: ${usd(b.value)} / eşik ${usd(b.threshold)}`;
  if (b.metric.endsWith('Ms')) return `${label}: ${formatDecimal(b.value, 0)} ms / eşik ${formatDecimal(b.threshold, 0)} ms`;
  return `${label}: ${b.value} / eşik ${b.threshold}`;
}

export const JOBS: { key: AdminJob; name: string; schedule: string; effect: string; confirmWord?: string; tone: 'primary' | 'danger' }[] = [
  { key: 'friend-suggestions', name: 'Arkadaş önerileri', schedule: 'Gece 03:00 · tüm kullanıcılar', effect: 'Bütün kullanıcıların arkadaş önerileri yeniden hesaplanır. Büyük kullanıcı sayısında birkaç dakika sürebilir.', tone: 'primary' },
  { key: 'notification-cleanup', name: 'Bildirim temizliği', schedule: 'Zamanlanmış temizlik', effect: 'Eski bildirimler kalıcı olarak silinir.', tone: 'danger' },
  { key: 'season-reset', name: 'Sezon sıfırlama', schedule: 'Günlük 04:00 · 6 ayda bir sıfırlar', effect: 'Herkesin yıldızı düşürülür (iki seviye, taban 2. seviye). Bu işlem geri alınamaz ve süre kontrolü atlanır.', confirmWord: 'Sezon sıfırlama', tone: 'danger' },
];

function Stat({ label, value, meta, breach }: { label: string; value: ReactNode; meta?: ReactNode; breach?: boolean }) {
  return (
    <div className="stat" data-status={breach ? 'breach' : undefined}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {meta && <div className="stat-meta">{meta}</div>}
    </div>
  );
}

function InfraSection({ m }: { m: AdminMetrics }) {
  const breached = new Set(m.alarms.map((a) => a.metric));
  const providers = Object.entries(m.external).filter(([k, v]) => k !== 'day' && v && typeof v === 'object') as [string, ExternalProviderUsage][];
  const ok = <StatusBadge tone="success">Normal</StatusBadge>;
  const bad = <StatusBadge tone="danger">Eşik aşıldı</StatusBadge>;
  return (
    <>
      <h2 className="section-title">İstek ve altyapı</h2>
      <div className="grid grid-stats">
        <Stat label="p95 yanıt süresi" value={`${n(m.requests.p95)} ms`} meta={`p50 ${n(m.requests.p50)} ms · p99 ${n(m.requests.p99)} ms`} />
        <Stat label="Hata oranı" value={pct(m.requests.errorRate)} meta={<>{n(m.requests.count)} istek · {breached.has('errorRate') ? bad : ok}</>} breach={breached.has('errorRate')} />
        <Stat label="Redis isabet" value={pct(m.redis.hitRate, 0)} meta={`${n(m.redis.hits)} isabet / ${n(m.redis.misses)} ıska`} />
        <Stat label="Event loop gecikmesi" value={m.eventLoopLagMs ? `${formatDecimal(m.eventLoopLagMs.p95, 0)} ms` : '—'} meta={<>p95 · {breached.has('eventLoopLagP95Ms') ? bad : ok}</>} breach={breached.has('eventLoopLagP95Ms')} />
        <Stat label="DB bağlantısı" value={n(m.db?.activeConnections)} meta="pg_stat_activity" />
      </div>
      <h2 className="section-title">Günlük dış servis maliyeti</h2>
      {providers.length === 0 ? (
        <p className="subtle">Bugün dış servis çağrısı kaydı yok.</p>
      ) : (
        <div className="grid grid-stats">
          {providers.map(([k, v]) => {
            const br = breached.has(PROVIDER_ALARM[k] ?? '');
            return <Stat key={k} label={PROVIDER_LABELS[k] ?? k} value={usd(v.costUsd)} meta={<>{n(v.calls)} çağrı{br ? <> · {bad}</> : null}</>} breach={br} />;
          })}
        </div>
      )}
    </>
  );
}

/** `/panel/admin` — Metrikler (#552, tasarım `admin-metrikler.html`). */
export default function MetricsPage() {
  const metrics = useAsync(getMetrics, [], 'Metrikler yüklenemedi.');
  const stats = useAsync(getStats, [], 'Platform sayıları yüklenemedi.');
  const funnel = useAsync(() => getFunnelSummary(7), [], 'Huni özeti yüklenemedi.');
  const [job, setJob] = useState<(typeof JOBS)[number] | null>(null);
  const [typed, setTyped] = useState('');
  const [running, setRunning] = useState<AdminJob | null>(null);

  function refreshAll() {
    metrics.reload();
    stats.reload();
    funnel.reload();
  }

  async function run() {
    if (!job || running) return;
    if (job.confirmWord && typed !== job.confirmWord) return;
    const j = job;
    setRunning(j.key);
    try {
      const res = await runJob(j.key);
      toast(res?.message || `${j.name} çalıştırıldı.`, 'success');
      setJob(null);
      setTyped('');
    } catch (err) {
      const detail = getErrorBody(err)?.detail;
      toast(`${getErrorMessage(err, 'Job çalıştırılamadı.')}${typeof detail === 'string' && detail ? ` — ${detail}` : ''}`, 'error');
    } finally {
      setRunning(null);
    }
  }

  const alarms = metrics.data?.alarms ?? [];
  const s = stats.data;

  return (
    <>
      <PageHeader
        title="Metrikler"
        description="Bu değerler isteği karşılayan sunucu kopyasına aittir (replika başına); yenilemede sıçrayabilir."
        action={<Button variant="secondary" onClick={refreshAll} loading={metrics.loading || stats.loading || funnel.loading}>Yenile</Button>}
      />

      {alarms.length > 0 && (
        <div className="section">
          <Alert tone="danger" title={`${alarms.length} alarm aktif`}>
            <ul style={{ margin: 0, paddingLeft: 'var(--space-5)' }}>{alarms.map((a) => <li key={a.metric}>{formatBreach(a)}</li>)}</ul>
          </Alert>
        </div>
      )}

      <section aria-label="İstek ve altyapı">
        {metrics.loading && !metrics.data ? <SkeletonBlock rows={4} /> : metrics.error ? <ErrorState message={metrics.error} onRetry={metrics.reload} /> : metrics.data && <InfraSection m={metrics.data} />}
      </section>

      <section aria-labelledby="platform-t">
        <h2 className="section-title" id="platform-t">Platform</h2>
        {stats.loading && !s ? <SkeletonBlock rows={3} /> : stats.error ? <ErrorState message={stats.error} onRetry={stats.reload} /> : s && (
          <div className="grid grid-stats">
            <Stat label="Toplam kullanıcı" value={n(s.totalUsers)} meta={`bugün +${n(s.newUsersToday)} kayıt`} />
            <Stat label="Bugün giriş yapan" value={n(s.activeUsersToday)} meta={`${n(s.activeRestaurantsToday)} restoran`} />
            <Stat label="Onaylı restoran" value={n(s.approvedRestaurants)} meta={`${n(s.pendingRestaurants)} bekleyen başvuru`} />
            <Stat label="Toplam yorum" value={n(s.totalReviews)} meta={`${n(s.totalFavorites)} favori`} />
            <Stat label="Aktif abonelik" value={n(s.activePremium)} />
            <Stat label="Gönderilen öneri" value={n(s.totalRecommendations)} />
          </div>
        )}
      </section>

      <section aria-labelledby="funnel-t" className="section">
        <h2 className="section-title" id="funnel-t">Ürün analitiği (son 7 gün)</h2>
        {funnel.loading && !funnel.data ? <SkeletonBlock rows={3} /> : funnel.error ? <ErrorState message={funnel.error} onRetry={funnel.reload} /> : funnel.data && (
          funnel.data.events.length === 0 ? <div className="card"><p className="subtle">Son 7 günde olay kaydı yok.</p></div> : (
            <div className="card card-flush">
              <DataTable caption="Olay sayıları" rows={funnel.data.events} rowKey={(e) => e.name} columns={[
                { key: 'name', header: 'Olay', render: (e) => <span className="log">{e.name}</span> },
                { key: 'count', header: 'Sayı', className: 'num', render: (e) => n(e.count) },
              ]} />
            </div>
          )
        )}
      </section>

      <section className="card card-flush section" id="joblar" aria-labelledby="jobs-t">
        <div className="card-header" style={{ padding: 'var(--space-4) var(--space-5) 0' }}>
          <h2 id="jobs-t" className="card-title">Joblar</h2>
          <span className="subtle">Elle tetikleme kilitsiz çalışır; denetim kaydına yazılır.</span>
        </div>
        <DataTable caption="Elle tetiklenebilen joblar" rows={JOBS} rowKey={(j) => j.key} columns={[
          { key: 'name', header: 'Job', render: (j) => <><span className="cell-title">{j.name}</span><div className="subtle">{j.schedule}</div></> },
        ]} actions={(j) => (
          <Button size="sm" variant="secondary" loading={running === j.key} onClick={() => { setTyped(''); setJob(j); }}>Çalıştır</Button>
        )} />
      </section>

      <Dialog
        open={!!job}
        title="Job çalıştırılsın mı?"
        onClose={() => { if (!running) { setJob(null); setTyped(''); } }}
        onSubmit={run}
        footer={(
          <>
            <Button variant="secondary" onClick={() => { setJob(null); setTyped(''); }} disabled={!!running}>Vazgeç</Button>
            <Button type="submit" variant={job?.tone ?? 'primary'} loading={!!running} disabled={!!job?.confirmWord && typed !== job.confirmWord}>Çalıştır</Button>
          </>
        )}
      >
        {job && (
          <div className="stack">
            <p><strong>{job.name}</strong> şimdi çalıştırılacak. {job.effect}</p>
            {job.confirmWord && (
              <div className="field">
                <label className="label" htmlFor="job-confirm">Onaylamak için <strong>{job.confirmWord}</strong> yazın</label>
                <input id="job-confirm" className="input" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
              </div>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
