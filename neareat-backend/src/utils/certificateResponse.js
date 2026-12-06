'use strict';

/**
 * Vergi levhası ham dosya yanıtı (issue #550). Kullanıcının yüklediği bir dosya ADMIN'in
 * tarayıcısında, admin oturum çerezinin geçerli olduğu origin'de açılıyor — bu yüzden yanıt,
 * içeriğin betik olarak çalışamayacağı şekilde kilitlenir:
 *
 *  - `Content-Type`: beyandan değil İÇERİKTEN tespit edilen tür (utils/fileSignature).
 *  - `X-Content-Type-Options: nosniff`: tarayıcı türü tahmin edip HTML/JS'e çeviremez.
 *  - CSP: `default-src 'none'` (betik, bağlantı, form, alt kaynak yok); `frame-ancestors 'self'`
 *    → yalnızca panelin kendisi gömebilir (başka site çerçeveye alamaz).
 *  - Görseller ve indirmeler ek olarak `sandbox` alır (benzersiz origin, betik yok).
 *    PDF satır içi gösterimde `sandbox` VERİLMEZ: Chromium yerleşik PDF görüntüleyicisini
 *    sandbox'lı belgede açmıyor (eklenti bayrağı kaldırılamaz) ve gömülü görüntüleme hiç
 *    çalışmazdı. PDF yine `script-src 'none'` + `object-src 'none'` + nosniff altında;
 *    tarayıcıların PDF görüntüleyicileri belgeyi kendi yalıtılmış sürecinde/origin'inde açar,
 *    PDF içi JS sayfamızın origin'ine erişemez. (Tarayıcıda doğrulama: test ekibi — raporda.)
 *  - `Content-Disposition`: inline (görüntüleme) ya da attachment (`?download=1`); Türkçe
 *    karakterli ad RFC 5987 `filename*` ile, ASCII yedeğiyle.
 *  - `Cache-Control: no-store`: kişisel/vergisel belge paylaşılan önbellekte kalmaz.
 */

const BASE_CSP = [
  "default-src 'none'",
  "img-src 'self' data:",
  "style-src 'unsafe-inline'",
  "script-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
];

/** Saf: başlıklar (test edilir). */
function buildCertificateHeaders({ type, fileName, size }, { download = false } = {}) {
  const isPdf = type === 'application/pdf';
  const sandbox = download || !isPdf;
  const asciiName = String(fileName)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i').replace(/İ/g, 'I')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-')
    .slice(0, 120) || 'vergi-levhasi';
  const disposition = `${download ? 'attachment' : 'inline'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
  return {
    'Content-Type': type,
    'Content-Length': String(size),
    'Content-Disposition': disposition,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': [...BASE_CSP, ...(sandbox ? ['sandbox'] : [])].join('; '),
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
  };
}

/**
 * @param {import('express').Response} res
 * @param {{ buffer: Buffer, type: string, fileName: string }} file
 * @param {{ download?: boolean }} [opts] tür tanınmıyorsa her zaman attachment
 */
function sendCertificateFile(res, file, { download = false } = {}) {
  const forceDownload = download || file.type === 'application/octet-stream';
  res.set(buildCertificateHeaders({ ...file, size: file.buffer.length }, { download: forceDownload }));
  res.status(200).end(file.buffer);
}

module.exports = { buildCertificateHeaders, sendCertificateFile };
