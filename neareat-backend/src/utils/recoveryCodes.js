'use strict';

/**
 * Admin 2FA kurtarma kodları (issue #546): 10 adet, tek kullanımlık, `XXXXX-XXXXX` biçiminde.
 *
 * Alfabe 32 karakter (karışan 0/O, 1/I yok) → kod başına 50 bit rastgelelik. Bu entropide
 * kaba kuvvet anlamsız olduğu için yavaş hash (bcrypt) yerine HMAC-SHA256 (`utils/tokenHash`,
 * alan öneki `mfarc:`) kullanılır: girişte 10 bcrypt karşılaştırması ~1 sn gecikme eklerdi.
 * DB'de YALNIZCA hash'ler durur.
 *
 * Karşılaştırma büyük/küçük harf, tire ve boşluk duyarsızdır (`normalizeRecoveryCode`).
 */

const crypto = require('crypto');
const { hashToken } = require('./tokenHash');

const RECOVERY_CODE_COUNT = 10;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 karakter
const GROUP = 5;

function randomGroup() {
  let s = '';
  for (let i = 0; i < GROUP; i += 1) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}

/** @returns {string[]} düz metin kodlar (kullanıcıya YALNIZCA bir kez gösterilir) */
function generateRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  const out = new Set();
  while (out.size < count) out.add(`${randomGroup()}-${randomGroup()}`);
  return [...out];
}

/** @returns {string|null} normalleştirilmiş 10 karakter ya da geçersizse null (istisna yok). */
function normalizeRecoveryCode(input) {
  if (typeof input !== 'string') return null;
  const s = input.toUpperCase().replace(/[\s-]+/g, '');
  if (s.length !== GROUP * 2) return null;
  for (const ch of s) if (!ALPHABET.includes(ch)) return null;
  return s;
}

/** @returns {string|null} */
function hashRecoveryCode(input) {
  const n = normalizeRecoveryCode(input);
  return n ? hashToken(`mfarc:${n}`) : null;
}

module.exports = {
  RECOVERY_CODE_COUNT,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  hashRecoveryCode,
};
