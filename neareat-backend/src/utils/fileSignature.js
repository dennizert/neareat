'use strict';

/**
 * Vergi levhası dosya türü doğrulaması (issue #550).
 *
 * Tür, istemcinin beyanından DEĞİL içeriğin ilk baytlarından (dosya imzası / magic bytes)
 * belirlenir. Kabul edilenler: JPEG, PNG, PDF. Levha DB'de data URL olarak durur
 * (`RestaurantProfile.taxCertificateData`); kabul edilen değer içerikten tespit edilen türle
 * yeniden yazılır (`data:<tespit edilen tür>;base64,...`) → admin'e servis edilen
 * `Content-Type` her zaman içerikle uyumludur.
 *
 * Beyan/içerik uyumu kuralı:
 *  - PDF beyanı ↔ PDF içerik, görsel beyanı ↔ görsel içerik zorunlu (ör. `application/pdf`
 *    beyanlı PNG ya da `image/jpeg` beyanlı PDF → red).
 *  - Görseller ARASINDA (JPEG ↔ PNG) uyuşmazlık reddedilmez, tespit edilen türle düzeltilir:
 *    mobil uygulama seçilen görseli türünden bağımsız `data:image/jpeg` önekiyle gönderiyor
 *    (RestaurantRegisterScreen); Android'de PNG seçilirse içerik PNG kalır. Bunu reddetmek
 *    mevcut mobil başvuruyu kırardı (issue #550 "mobil sözleşme değişmez"). Güvenlik açısından
 *    zararsız: servis edilen tür zaten içerikten gelir.
 *  - İmzası tanınmayan içerik (çalıştırılabilir dosya, HTML, SVG...) her durumda red.
 */

const MAX_TAX_CERTIFICATE_BYTES = 5 * 1024 * 1024;

const TYPES = Object.freeze({
  JPEG: 'image/jpeg',
  PNG: 'image/png',
  PDF: 'application/pdf',
});

const EXTENSIONS = Object.freeze({
  [TYPES.JPEG]: 'jpg',
  [TYPES.PNG]: 'png',
  [TYPES.PDF]: 'pdf',
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_SIG = Buffer.from('%PDF-', 'ascii');
const PDF_HEADER_WINDOW = 1024;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
// `%PDF-` öncesinde izin verilen baytlar: PDF boşluk karakterleri (NUL, HT, LF, FF, CR, SP).
const PDF_LEADING_BYTES = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);

/**
 * PDF başlığı spesifikasyona göre ilk 1024 bayt içinde olabilir (başta BOM/boşluk üreten
 * yazılımlar); yalnızca 0. bayta bakmak geçerli PDF'leri reddederdi (inceleme 9). Ancak
 * başlıktan önce yalnızca isteğe bağlı bir UTF-8 BOM ve boşluk/NUL baytları olabilir: önünde
 * başka içerik (ör. HTML) bulunan dosya PDF sayılmaz.
 * @param {Buffer} buf
 */
function hasPdfHeader(buf) {
  const head = buf.subarray(0, PDF_HEADER_WINDOW);
  const idx = head.indexOf(PDF_SIG);
  if (idx === -1) return false;
  const start = head.subarray(0, UTF8_BOM.length).equals(UTF8_BOM) ? UTF8_BOM.length : 0;
  for (let i = start; i < idx; i += 1) {
    if (!PDF_LEADING_BYTES.has(head[i])) return false;
  }
  return true;
}

/** @param {Buffer} buf @returns {string|null} */
function detectFileType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return TYPES.JPEG;
  if (buf.length >= PNG_SIG.length && buf.subarray(0, PNG_SIG.length).equals(PNG_SIG)) return TYPES.PNG;
  if (hasPdfHeader(buf)) return TYPES.PDF;
  return null;
}

function normalizeDeclared(type) {
  const t = String(type || '').trim().toLowerCase();
  if (t === 'image/jpg' || t === 'image/pjpeg') return TYPES.JPEG;
  return t || null;
}

const DATA_URL_RE = /^data:([^;,]*)(?:;[^,]*)?;base64,/i;

/**
 * Data URL ya da düz base64 metnini çözer.
 * @returns {{ declared: string|null, base64: string } | null}
 */
function splitDataUrl(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  const m = v.match(DATA_URL_RE);
  if (m) return { declared: normalizeDeclared(m[1]), base64: v.slice(m[0].length) };
  if (v.startsWith('data:')) return null; // base64 olmayan data URL (ör. düz metin/SVG) kabul edilmez
  return { declared: null, base64: v };
}

function isBase64(s) {
  return /^[A-Za-z0-9+/\r\n]*={0,2}$/.test(s);
}

/** Base64 metnin çözülmüş bayt sayısı (çözmeden). */
function decodedLength(b64) {
  const clean = b64.replace(/[\r\n]/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - pad;
}

const ERRORS = Object.freeze({
  INVALID: 'Vergi levhası okunamadı. Lütfen dosyayı yeniden yükleyin.',
  TYPE: 'Vergi levhası yalnızca JPG, PNG veya PDF olabilir.',
  MISMATCH: 'Vergi levhası dosyasının içeriği belirtilen türle uyuşmuyor. Lütfen geçerli bir JPG, PNG veya PDF yükleyin.',
  SIZE: 'Vergi levhası en fazla 5 MB olabilir.',
});

/**
 * Başvurudaki levhayı doğrular. Saf fonksiyon — HTTP bilmez.
 * @param {unknown} value
 * @returns {{ ok: true, value: string|null, type: string|null } | { ok: false, error: string }}
 */
function validateTaxCertificate(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null, type: null };
  const parts = splitDataUrl(value);
  if (!parts || !parts.base64 || !isBase64(parts.base64)) return { ok: false, error: ERRORS.INVALID };
  if (decodedLength(parts.base64) > MAX_TAX_CERTIFICATE_BYTES) return { ok: false, error: ERRORS.SIZE };

  const buf = Buffer.from(parts.base64, 'base64');
  if (buf.length === 0) return { ok: false, error: ERRORS.INVALID };
  if (buf.length > MAX_TAX_CERTIFICATE_BYTES) return { ok: false, error: ERRORS.SIZE };

  const detected = detectFileType(buf);
  if (!detected) return { ok: false, error: ERRORS.TYPE };

  const declared = parts.declared;
  if (declared) {
    const declaredIsPdf = declared === TYPES.PDF;
    const declaredIsImage = declared === TYPES.JPEG || declared === TYPES.PNG;
    if (!declaredIsPdf && !declaredIsImage) return { ok: false, error: ERRORS.TYPE };
    if (declaredIsPdf !== (detected === TYPES.PDF)) return { ok: false, error: ERRORS.MISMATCH };
  }

  return { ok: true, value: `data:${detected};base64,${buf.toString('base64')}`, type: detected };
}

/**
 * Kayıtlı levhayı (data URL ya da eski düz base64) baytlara ve İÇERİKTEN tespit edilen türe çözer.
 * Faz 1 öncesi kayıtların türü beyanına güvenilmez; tür her zaman içerikten gelir.
 * @returns {{ buffer: Buffer, type: string|null } | null}
 */
function decodeStoredCertificate(value) {
  const parts = splitDataUrl(value);
  if (!parts || !parts.base64 || !isBase64(parts.base64)) return null;
  const buffer = Buffer.from(parts.base64, 'base64');
  if (!buffer.length) return null;
  return { buffer, type: detectFileType(buffer) };
}

/** Kayıtlı levhanın türü — yalnızca ilk baytlar çözülür (büyük dosyayı belleğe tam açmadan). */
function detectStoredCertificateType(value) {
  const parts = splitDataUrl(value);
  if (!parts || !parts.base64) return null;
  const head = parts.base64.replace(/[\r\n]/g, '').slice(0, 1368); // 1026 bayt: PDF başlık penceresi
  if (!isBase64(head)) return null;
  return detectFileType(Buffer.from(head, 'base64'));
}

module.exports = {
  MAX_TAX_CERTIFICATE_BYTES,
  TYPES,
  EXTENSIONS,
  ERRORS,
  detectFileType,
  validateTaxCertificate,
  decodeStoredCertificate,
  detectStoredCertificateType,
};
