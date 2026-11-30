// Uç-bazlı zod şemaları (S14-B2). validate(schema) middleware'i ile kullanılır.
// Mesajlar Türkçe ve mevcut davranışla uyumlu tutulur (kabul/ret durum kodları değişmez).
const { z } = require('zod');

// Zod v4: şemada özel mesajı olmayan hatalar (eksik alan, yanlış tip) da Türkçe dönsün.
// v3'te bunlar İngilizce "Required" idi; mobil `error` alanını kullanıcıya gösteriyor.
z.config(z.locales.tr());

const PASSWORD_MSG = 'Şifre 8-128 karakter arasında olmalı';

// POST /api/auth/register
const registerSchema = z.object({
  email: z.string().min(1, 'email zorunlu').transform((s) => s.trim().toLowerCase()),
  password: z.string().min(8, PASSWORD_MSG).max(128, PASSWORD_MSG),
  displayName: z.string().transform((s) => s.trim()).pipe(z.string().min(2, 'İsim en az 2 karakter olmalı')),
});

// POST /api/auth/login/email
const loginEmailSchema = z.object({
  email: z.string().min(1, 'email zorunlu').transform((s) => s.trim().toLowerCase()),
  password: z.string().min(1, 'password zorunlu'),
});

// POST /api/reviews
const reviewCreateSchema = z.object({
  placeId: z.string().min(1, 'placeId zorunlu'),
  rating: z.coerce.number().int().min(1, 'rating 1-5 arasında olmalı').max(5, 'rating 1-5 arasında olmalı'),
  body: z.string().min(1, 'body zorunlu'),
  placeName: z.string().optional(),
});

// PUT /api/reviews/:reviewId — kısmi güncelleme; gönderilen alan doğrulanır.
// Create yolu doğrulanıyordu ama update ham `{ rating, body }` yazıyordu: rating=30000
// kaydedilip restoran ortalamasını bozabiliyor, sayısal olmayan değer Prisma'yı
// patlatıp 500 döndürüyordu.
const reviewUpdateSchema = z.object({
  rating: z.coerce.number().int().min(1, 'rating 1-5 arasında olmalı').max(5, 'rating 1-5 arasında olmalı').optional(),
  body: z.string().min(1, 'body boş olamaz').optional(),
}).refine((d) => d.rating !== undefined || d.body !== undefined, {
  message: 'rating veya body gönderilmeli',
});

// POST /api/auth/web/google — Google Identity Services `credential` (ID token).
const webGoogleLoginSchema = z.object({
  credential: z.string().min(1, 'credential zorunlu').max(4096, 'credential çok uzun'),
});

// ─── Admin web 2FA (#548) ──────────────────────────────────────────────────────
// Kodlar string ya da sayı gelebilir (istemci `<input inputmode=numeric>` değerini sayıya
// çevirebilir); biçim kontrolü servistedir (yanlış biçim de "hatalı kod" sayılır, istisna yok).
const codeValue = z.union([z.string(), z.number()], { error: 'Kod zorunlu' }).transform((v) => String(v)).pipe(z.string().max(64, 'Kod çok uzun'));

// POST /api/admin/login/web/mfa — { code } ya da { recoveryCode }, ikisinden yalnızca biri.
const adminMfaVerifySchema = z.object({
  code: codeValue.optional(),
  recoveryCode: codeValue.optional(),
}).refine((b) => (b.code === undefined) !== (b.recoveryCode === undefined), {
  message: 'Doğrulama kodu ya da kurtarma kodu girin.',
});

// enroll/confirm, reenroll/confirm
const adminEmailCodeSchema = z.object({ emailCode: codeValue });

// enroll/activate, reenroll/activate, recovery-codes
const adminTotpSchema = z.object({ code: codeValue });

// enroll/start — ilk kayıtta gövdesiz; oturum içi yeniden kurulumda `{ password }` (zorunluluğu
// serviste: yalnızca yeniden kurulumda istenir).
const adminEnrollStartSchema = z.object({
  password: z.string().min(1, 'Şifre zorunlu').max(256, 'Şifre çok uzun').optional(),
});

module.exports = {
  registerSchema, loginEmailSchema, reviewCreateSchema, reviewUpdateSchema, webGoogleLoginSchema,
  adminMfaVerifySchema, adminEmailCodeSchema, adminTotpSchema, adminEnrollStartSchema,
};
