import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/AuthLayout';
import { EmptyState } from '../../components/Feedback';

/** Menü öğesinin sayfası henüz yazılmadıysa (ayrı issue) yer tutucu. */
export default function AdminPlaceholderPage({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <div className="card"><EmptyState icon="info" title="Bu sayfa hazırlanıyor">Bu bölüm yakında kullanılabilir olacak.</EmptyState></div>
    </>
  );
}

export function AdminNotFoundPage() {
  return (
    <div className="card">
      <EmptyState icon="alert" title="Sayfa bulunamadı" action={<Link className="btn btn-primary" to="/admin">Metriklere dön</Link>}>
        Aradığınız sayfa taşınmış ya da hiç var olmamış olabilir.
      </EmptyState>
    </div>
  );
}
