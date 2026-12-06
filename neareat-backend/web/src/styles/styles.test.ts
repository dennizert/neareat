// jsdom yerleşim hesaplamaz; görsel hataların kural düzeyinde geri gelmemesi için CSS metni denetlenir.
import { describe, expect, it } from 'vitest';
// `css: false` (vitest) `?raw` içeriğini boşaltır → dosya doğrudan okunur.
// Web tsconfig'i node tiplerini içermiyor, ama Playwright gibi bir bağımlılık onları
// dolaylı yükleyebiliyor. Statik `import 'node:fs'` bu yüzden bir ortamda tip hatası, diğerinde
// "kullanılmayan @ts-expect-error" hatası veriyordu. Dinamik içe aktarma ikisinde de tipsiz
// (any) kalır ve test node ortamında aynı şekilde çalışır.
const nodeFs = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};

const appCss: string = readFileSync('src/styles/app.css', 'utf8') // vitest kökü: web/;

describe('uygulama CSS kuralları', () => {
  it('#551: toast simgesi sabit boyutlu ve toast bölgesi tıklamayı yakalamaz', () => {
    expect(appCss).toMatch(/\.toast svg\s*\{[^}]*width:\s*20px;[^}]*height:\s*20px/);
    expect(appCss).toMatch(/\.toast-region\s*\{[^}]*pointer-events:\s*none/);
  });
  it('#553: PDF belge simgesi boyutlu kapta', () => {
    expect(appCss).toMatch(/\.doc-icon\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px/);
    expect(appCss).toMatch(/\.doc-icon svg\s*\{[^}]*width:\s*100%/);
  });
});
