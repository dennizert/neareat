import { useState } from 'react';
import { Alert } from '../Feedback';
import { taxCertificateFileUrl } from '../../api/admin';
import type { TaxCertificateType } from '../../types/admin';

/**
 * Vergi levhası görüntüleyici (#553, FAZ2-ANALIZ §3-F). Kaynak HER ZAMAN #550'nin aynı
 * origin ham belge ucudur — levha data URL olarak DOM'a/iframe'e konmaz (panel CSP'si +
 * PDF içi betik riski). Belgeyi betiksiz servis etmek (kısıtlı CSP, nosniff) backend'dedir.
 *
 * PDF neden `sandbox`'sız iframe: Chromium, `sandbox` niteliği taşıyan çerçevede yerleşik PDF
 * görüntüleyiciyi engeller (belge hiç görünmez). Koruma, ham ucun kendi yanıt başlıklarıyla
 * (#550: kısıtlı CSP, `X-Content-Type-Options: nosniff`) sağlanır; ayrıca "indir" her zaman var.
 */
export function TaxCertificateViewer({ restaurantId, hasCertificate, type, name }: {
  restaurantId: string;
  hasCertificate: boolean;
  type: TaxCertificateType | null | undefined;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!hasCertificate) return <p className="subtle">Vergi levhası yüklenmemiş.</p>;

  const url = taxCertificateFileUrl(restaurantId);
  const ext = type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : '';
  const fileName = `vergi-levhasi-${name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'restoran'}${ext ? `.${ext}` : ''}`;
  const links = (
    <div className="row">
      <a className="btn btn-secondary btn-sm" href={url} target="_blank" rel="noopener noreferrer">Yeni sekmede aç</a>
      <a className="btn btn-secondary btn-sm" href={taxCertificateFileUrl(restaurantId, true)} download={fileName}>İndir</a>
    </div>
  );

  let body;
  if (failed || !type) {
    body = (
      <Alert tone="warning" title="Levha görüntülenemiyor — indirin.">
        {type ? 'Belge tarayıcıda açılamadı.' : 'Belgenin türü tespit edilemedi.'} Onay ve red yine yapılabilir.
      </Alert>
    );
  } else if (type === 'application/pdf') {
    body = (
      <>
        <iframe className="doc-viewer" src={url} title={`${name} vergi levhası (PDF)`} referrerPolicy="no-referrer" loading="lazy" />
        <p className="subtle">Belge görünmüyorsa yeni sekmede açın ya da indirin.</p>
      </>
    );
  } else {
    body = <img className="doc-image" src={url} alt={`${name} vergi levhası`} referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }

  return <div className="stack-sm">{body}{links}</div>;
}
