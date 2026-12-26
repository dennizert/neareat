'use strict';

/** #550 — vergi levhası içerik (dosya imzası) doğrulaması + ham belge başlıkları. */

const fs = require('../../../src/utils/fileSignature');
const { buildCertificateHeaders } = require('../../../src/utils/certificateResponse');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 2)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF', 'ascii');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 0)]);
const HTML = Buffer.from('<html><script>alert(1)</script></html>');

const dataUrl = (type, buf) => `data:${type};base64,${buf.toString('base64')}`;

describe('detectFileType', () => {
  it('JPEG / PNG / PDF imzaları', () => {
    expect(fs.detectFileType(JPEG)).toBe('image/jpeg');
    expect(fs.detectFileType(PNG)).toBe('image/png');
    expect(fs.detectFileType(PDF)).toBe('application/pdf');
  });
  it('PDF başlığı ilk 1024 bayt içinde (başta BOM/boşluk) kabul; daha sonrası red', () => {
    const lead = (n) => Buffer.concat([Buffer.alloc(n, 0x20), PDF]);
    expect(fs.detectFileType(lead(3))).toBe('application/pdf');
    expect(fs.detectFileType(lead(1000))).toBe('application/pdf');
    expect(fs.detectFileType(lead(1100))).toBeNull();
    expect(fs.detectStoredCertificateType(dataUrl('application/pdf', lead(1000)))).toBe('application/pdf');
  });

  it('%PDF- öncesinde yalnızca BOM ve boşluk/NUL baytları kabul; başka içerik varsa PDF değil', () => {
    const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
    expect(fs.detectFileType(Buffer.concat([BOM, PDF]))).toBe('application/pdf');
    expect(fs.detectFileType(Buffer.concat([BOM, Buffer.from('\r\n \t\f\0', 'binary'), PDF]))).toBe('application/pdf');
    expect(fs.detectFileType(Buffer.concat([Buffer.alloc(10, 0), PDF]))).toBe('application/pdf');

    const htmlMarked = Buffer.from('<html><!-- %PDF-1.4 --><script>alert(1)</script></html>', 'ascii');
    expect(fs.detectFileType(htmlMarked)).toBeNull();
    expect(fs.detectFileType(Buffer.concat([Buffer.from('x'), PDF]))).toBeNull();
    expect(fs.detectFileType(Buffer.concat([Buffer.from(' '), BOM, PDF]))).toBeNull(); // BOM yalnızca en başta
    expect(fs.detectStoredCertificateType(dataUrl('application/pdf', htmlMarked))).toBeNull();
    expect(fs.decodeStoredCertificate(dataUrl('application/pdf', htmlMarked)).type).toBeNull();
    expect(fs.validateTaxCertificate(dataUrl('application/pdf', htmlMarked))).toEqual({ ok: false, error: fs.ERRORS.TYPE });
  });

  it('tanınmayan içerik null', () => {
    expect(fs.detectFileType(EXE)).toBeNull();
    expect(fs.detectFileType(HTML)).toBeNull();
    expect(fs.detectFileType(Buffer.alloc(2))).toBeNull();
  });
});

describe('validateTaxCertificate', () => {
  it('levhasız başvuru kabul (null)', () => {
    expect(fs.validateTaxCertificate(undefined)).toEqual({ ok: true, value: null, type: null });
    expect(fs.validateTaxCertificate('')).toEqual({ ok: true, value: null, type: null });
  });

  it.each([
    ['image/jpeg', JPEG, 'image/jpeg'],
    ['image/png', PNG, 'image/png'],
    ['application/pdf', PDF, 'application/pdf'],
    ['image/jpg', JPEG, 'image/jpeg'],
  ])('%s geçerli', (declared, buf, expected) => {
    const r = fs.validateTaxCertificate(dataUrl(declared, buf));
    expect(r.ok).toBe(true);
    expect(r.type).toBe(expected);
    expect(r.value).toBe(dataUrl(expected, buf));
  });

  it('mobil uyumu: image/jpeg beyanlı PNG kabul, tür içerikten düzeltilir', () => {
    const r = fs.validateTaxCertificate(dataUrl('image/jpeg', PNG));
    expect(r).toEqual({ ok: true, value: dataUrl('image/png', PNG), type: 'image/png' });
  });

  it('application/pdf beyanlı PNG → uyuşmazlık', () => {
    expect(fs.validateTaxCertificate(dataUrl('application/pdf', PNG))).toEqual({ ok: false, error: fs.ERRORS.MISMATCH });
  });

  it('image/jpeg beyanlı PDF → uyuşmazlık', () => {
    expect(fs.validateTaxCertificate(dataUrl('image/jpeg', PDF))).toEqual({ ok: false, error: fs.ERRORS.MISMATCH });
  });

  it.each([
    ['application/pdf beyanlı EXE', dataUrl('application/pdf', EXE)],
    ['image/png beyanlı HTML', dataUrl('image/png', HTML)],
    ['beyansız EXE', EXE.toString('base64')],
  ])('%s → tür hatası', (_, value) => {
    expect(fs.validateTaxCertificate(value)).toEqual({ ok: false, error: fs.ERRORS.TYPE });
  });

  it('desteklenmeyen beyan (image/svg+xml) → tür hatası', () => {
    expect(fs.validateTaxCertificate(dataUrl('image/svg+xml', PNG))).toEqual({ ok: false, error: fs.ERRORS.TYPE });
  });

  it('base64 olmayan / bozuk değer → okunamadı', () => {
    expect(fs.validateTaxCertificate('data:text/html,<script>')).toEqual({ ok: false, error: fs.ERRORS.INVALID });
    expect(fs.validateTaxCertificate('data:image/png;base64,***')).toEqual({ ok: false, error: fs.ERRORS.INVALID });
    expect(fs.validateTaxCertificate(12345)).toEqual({ ok: false, error: fs.ERRORS.INVALID });
  });

  it('5 MB sınırı: tam 5 MB kabul, bir bayt fazlası red', () => {
    const max = fs.MAX_TAX_CERTIFICATE_BYTES;
    const atLimit = Buffer.concat([PDF.subarray(0, 8), Buffer.alloc(max - 8, 0x20)]);
    const over = Buffer.concat([PDF.subarray(0, 8), Buffer.alloc(max - 7, 0x20)]);
    expect(fs.validateTaxCertificate(dataUrl('application/pdf', atLimit)).ok).toBe(true);
    expect(fs.validateTaxCertificate(dataUrl('application/pdf', over))).toEqual({ ok: false, error: fs.ERRORS.SIZE });
  });
});

describe('kayıtlı levha türü (eski kayıtlar dahil)', () => {
  it('türsüz düz base64 kaydında tür içerikten tespit edilir', () => {
    expect(fs.detectStoredCertificateType(PDF.toString('base64'))).toBe('application/pdf');
    expect(fs.decodeStoredCertificate(PNG.toString('base64')).type).toBe('image/png');
  });
  it('beyan yanlış olsa da tür içerikten gelir', () => {
    expect(fs.detectStoredCertificateType(dataUrl('image/jpeg', PNG))).toBe('image/png');
  });
  it('tanınmayan/bozuk kayıt null', () => {
    expect(fs.detectStoredCertificateType('base64-gizli-veri')).toBeNull();
    expect(fs.detectStoredCertificateType(dataUrl('image/png', EXE))).toBeNull();
  });
});

describe('buildCertificateHeaders', () => {
  it('PDF satır içi: nosniff, no-store, betiksiz CSP, yalnız panel gömebilir', () => {
    const h = buildCertificateHeaders({ type: 'application/pdf', fileName: 'vergi-levhasi-Çiğ Köfte Şişli.pdf', size: 10 });
    expect(h['Content-Type']).toBe('application/pdf');
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Cache-Control']).toBe('no-store');
    expect(h['Content-Security-Policy']).toContain("default-src 'none'");
    expect(h['Content-Security-Policy']).toContain("script-src 'none'");
    expect(h['Content-Security-Policy']).toContain("frame-ancestors 'self'");
    expect(h['Content-Disposition']).toMatch(/^inline; filename="vergi-levhasi-Cig-Kofte-Sisli\.pdf"; filename\*=UTF-8''/);
    expect(h['Content-Disposition']).toContain(encodeURIComponent('Çiğ Köfte Şişli'));
    // Başlık değeri ASCII olmalı (Türkçe karakter HTTP başlığını bozmasın).
    expect(/^[\x20-\x7e]*$/.test(h['Content-Disposition'])).toBe(true);
  });

  it('görsel ve indirme yanıtları ek olarak sandbox alır', () => {
    expect(buildCertificateHeaders({ type: 'image/png', fileName: 'a.png', size: 1 })['Content-Security-Policy']).toMatch(/sandbox$/);
    const dl = buildCertificateHeaders({ type: 'application/pdf', fileName: 'a.pdf', size: 1 }, { download: true });
    expect(dl['Content-Disposition'].startsWith('attachment;')).toBe(true);
    expect(dl['Content-Security-Policy']).toMatch(/sandbox$/);
  });
});
