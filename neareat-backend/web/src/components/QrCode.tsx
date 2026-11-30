import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

/**
 * QR kodu TARAYICIDA YEREL çizilir (FAZ2-ANALIZ V3): `qrcode-generator` saf JS kodlayıcıdır,
 * ağ isteği yapmaz. Çıktı React SVG'si (innerHTML/data URL yok). Sır ya da otpauth URI'si
 * hiçbir dış servise gönderilmez.
 */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

export function QrCode({ value, label, size = 200 }: { value: string; label: string; size?: number }) {
  const matrix = useMemo(() => qrMatrix(value), [value]);
  const n = matrix.length;
  const quiet = 4; // standart sessiz bölge
  const dim = n + quiet * 2;
  // Tek path: her koyu modül bir kare. Tema ne olursa olsun beyaz zemin + siyah modül
  // (koyu temada ters renk bazı tarayıcı uygulamalarında okunmuyor).
  const d = useMemo(() => {
    const parts: string[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (matrix[r][c]) parts.push(`M${c + quiet} ${r + quiet}h1v1h-1z`);
    return parts.join('');
  }, [matrix, n]);
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${dim} ${dim}`}
      shapeRendering="crispEdges"
      style={{ display: 'block', maxWidth: '100%', height: 'auto', borderRadius: 'var(--radius-sm)' }}
    >
      <rect width={dim} height={dim} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** otpauth URI'sinden elle girilecek anahtar: `secret` parametresi, 4'lü gruplar. */
export function manualKeyFromUri(uri: string): string | null {
  try {
    const u = new URL(uri);
    const secret = u.searchParams.get('secret');
    return secret ? secret.replace(/\s+/g, '').toUpperCase() : null;
  } catch {
    const m = /[?&]secret=([^&]+)/i.exec(uri);
    return m ? decodeURIComponent(m[1]).replace(/\s+/g, '').toUpperCase() : null;
  }
}

export function groupKey(key: string, size = 4): string {
  return key.match(new RegExp(`.{1,${size}}`, 'g'))?.join(' ') ?? key;
}
