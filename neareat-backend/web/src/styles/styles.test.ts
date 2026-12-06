// jsdom yerleşim hesaplamaz; görsel hataların kural düzeyinde geri gelmemesi için CSS metni denetlenir.
import { describe, expect, it } from 'vitest';
// `css: false` (vitest) `?raw` içeriğini boşaltır → dosya doğrudan okunur.
// @ts-expect-error -- web tsconfig'i node tiplerini içermiyor; test node ortamında çalışır.
import { readFileSync } from 'node:fs';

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
