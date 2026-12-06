/**
 * İstemci tarafı CSV (#552). Excel'de Türkçe karakterler bozulmasın diye UTF-8 BOM'lu.
 * Hücre kaçırma RFC 4180: virgül, tırnak ya da satır sonu içeren hücre tırnağa alınır,
 * içteki tırnak ikilenir. Formül enjeksiyonu: `=`, `+`, `-`, `@` (ve sekme/CR) ile başlayan
 * metin hücresinin başına `'` eklenir → elektronik tabloda formül olarak çalışmaz.
 */
export const CSV_BOM = '﻿';
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value == null) return '';
  let s = String(value);
  if (typeof value === 'string' && FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface CsvColumn<T> { header: string; value: (row: T) => unknown }

export function toCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const lines = [columns.map((c) => csvCell(c.header)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(c.value(r))).join(','));
  return CSV_BOM + lines.join('\r\n') + '\r\n';
}
