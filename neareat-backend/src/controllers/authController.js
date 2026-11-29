const bcrypt = require('bcryptjs');
const logger = require('../utils/logger'); // S21-2
const { v4: uuidv4 } = require('uuid');
const prisma = require('../utils/prisma');
const { getAuth } = require('../services/firebase');
const { verifyGoogleIdToken } = require('../services/googleAuth');
const { signToken } = require('../utils/jwt');
const { hashToken } = require('../utils/tokenHash');
const { logRequest } = require('../services/logService');
const { sendVerificationEmail, sendPasswordResetEmail, sendWelcomeEmail } = require('../services/emailService');
const { cacheGet, cacheSet } = require('../services/redis');
const { sanitizeUser } = require('../utils/userDto'); // S21-1 — kullanıcı DTO sınırı tek yerde
const s3 = require('../services/s3');
const { linkGoogleToExistingAccount } = require('../services/googleAccountLink');
const { revokeAllWebSessions } = require('../services/webSessionService');
const {
  isLoginLocked, registerLoginFailure, clearLoginFailures, LOCKED_BODY,
} = require('../services/loginAttempts');
const { logSecurityEvent, EVENTS } = require('../middleware/securityLogger');

// E-posta-başına gönderim throttle'ı (S14-B1): mail-bomb + Resend kota tüketimini sınırlar.
// IP-bazlı authLimiter'ın üstüne, ADRES bazlı bir tavan koyar (IP rotasyonuna karşı).
const EMAIL_SEND_MAX = parseInt(process.env.EMAIL_SEND_MAX_PER_HOUR || '3', 10);
const EMAIL_SEND_WINDOW_SEC = 60 * 60;

// Bu e-posta+aksiyon için saatlik gönderim limitine ulaşıldıysa true döner (ve mail
// gönderilmemeli). Ulaşılmadıysa sayacı artırıp false döner. Redis erişilemezse fail-open
// (false) — kullanılabilirlik korunur, IP limiti yine devrede.
async function isEmailSendThrottled(action, email) {
  const key = `email-throttle:${action}:${String(email).toLowerCase()}`;
  const count = Number(await cacheGet(key).catch(() => 0)) || 0;
  if (count >= EMAIL_SEND_MAX) return true;
  await cacheSet(key, count + 1, EMAIL_SEND_WINDOW_SEC).catch(() => {});
  return false;
}

// Google ile giriş/kayıt. Mobilden gelen Google OAuth idToken'ı doğrular; googleId ile
// kullanıcı bulur, yoksa aynı e-postalı hesaba bağlar (account linking) ya da yeni oluşturur.
// Google hesapları doğrulanmış sayıldığından emailVerified=true atanır.
async function login(req, res, next) {
  try {
    const { idToken } = req.body;
    if (!idToken) return res.status(400).json({ error: 'idToken required' });

    // Mobilden gelen Google OAuth idToken'ı google-auth-library ile doğrula.
    // payload.sub Google'ın kalıcı kullanıcı kimliğidir (googleId olarak saklanır).
    const decoded = await verifyGoogleIdToken(idToken);
    if (!decoded?.email) return res.status(400).json({ error: 'Google hesabında e-posta bulunamadı' });

    // Hesapları e-postaya göre eşleştirdiğimiz için, Google'ın e-postayı DOĞRULADIĞINI
    // teyit etmemiz şart. Google payload'u `email_verified` döner; kod bunu hiç kontrol
    // etmiyordu ("Google hesapları doğrulanmış sayılır" varsayımı). Doğrulanmamış bir
    // Google e-postası, o adrese ait mevcut hesabı ele geçirmek için kullanılabilirdi.
    if (decoded.email_verified === false) {
      return res.status(400).json({ error: 'Google hesabınızın e-postası doğrulanmamış.' });
    }

    let user = await prisma.user.findUnique({ where: { googleId: decoded.sub } });
    let isNew = false;
    if (!user) {
      // googleId ile bulunamadı — aynı e-postayla mevcut bir hesap var mı?
      // (email/şifre ile kayıtlı ya da eski bir hesap olabilir.) Varsa googleId'yi
      // o hesaba bağla (account linking) — yeni kayıt yerine. Aksi halde P2002 (email unique).
      const existingByEmail = await prisma.user.findUnique({ where: { email: decoded.email } });
      if (existingByEmail) {
        // Bağlama + ön-kayıtla hesap devralma önlemi web Google girişiyle ORTAK servisten
        // (services/googleAccountLink.js — kuralın gerekçesi orada).
        user = await linkGoogleToExistingAccount(existingByEmail, decoded, {
          ip: req.ip, path: req.path, requestId: req.id,
        });
      } else {
        isNew = true;
        user = await prisma.user.create({
          data: {
            googleId: decoded.sub,
            email: decoded.email,
            displayName: decoded.name || decoded.email.split('@')[0],
            photoUrl: decoded.picture || null,
            authProvider: 'google',
            emailVerified: true, // Google hesapları doğrulanmış sayılır
            lastLoginAt: new Date(),
          },
        });
        // Google hesapları zaten doğrulu — kayıt anında hoş geldin maili gönder.
        sendWelcomeEmail(user.email, user.displayName)
          .catch(e => logger.error('[EMAIL] Hoş geldin gönderilemedi', { error: e.message }));
      }
    } else {
      user = await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    }

    const subscription = await prisma.subscription.findUnique({ where: { userId: user.id } });
    logRequest({ req: { ...req, user }, page: 'Giriş', action: isNew ? 'Google ile kayıt oldu' : 'Google ile giriş yaptı' }).catch(() => {});
    res.json({ user: sanitizeUser(user), subscription });
  } catch (err) {
    next(err);
  }
}

// E-posta/şifre ile kayıt. Şifreyi bcrypt'le hash'ler, e-posta doğrulama token'ı üretir
// (DB'de hash'li saklanır, e-postada ham gönderilir) ve hemen oturum JWT'si döner.
async function register(req, res, next) {
  try {
    // Input validasyonu validate(registerSchema) middleware'inde yapılır (S14-B2):
    // email burada zaten trim+lowercase, displayName trim edilmiş, password 8-128 doğrulanmış.
    const { email, password, displayName } = req.body;
    const trimmedName = displayName;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: 'Bu e-posta zaten kayıtlı' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const rawVerificationToken = uuidv4();
    const emailVerificationExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const user = await prisma.user.create({
      data: {
        email: email.toLowerCase(),
        displayName: trimmedName,
        passwordHash,
        authProvider: 'email',
        emailVerificationToken: hashToken(rawVerificationToken), // DB'de hash; e-postada ham
        emailVerificationExpiry,
      },
    });

    sendVerificationEmail(user.email, user.displayName, rawVerificationToken)
      .catch(e => logger.error('[EMAIL] Doğrulama gönderilemedi', { error: e.message }));

    const token = signToken(user.id);
    logRequest({ req: { ...req, user }, page: 'Kayıt', action: 'Email ile kayıt oldu', details: email.toLowerCase() }).catch(() => {});
    res.status(201).json({ user: sanitizeUser(user), subscription: null, token });
  } catch (err) {
    next(err);
  }
}

// Timing-safe dummy hash — user bulunamasa bile bcrypt süresi normalize edilir
const DUMMY_HASH = '$2a$10$X/KGqsN7fZa.LFpuN8VqreONKkfOX.jZTqf4RBm7J6FS2EeL9Ge8G';

// E-posta/şifre ile giriş. Kullanıcı bulunamasa bile sabit bir dummy hash ile bcrypt.compare
// çalıştırır (timing-safe): yanıt süresinden hesabın var olup olmadığı anlaşılamaz → kullanıcı
// enumerasyonunu engeller.
async function loginEmail(req, res, next) {
  try {
    // Validasyon validate(loginEmailSchema) middleware'inde (S14-B2); email trim+lowercase gelir.
    const { email, password } = req.body;

    // Hesap (e-posta) bazlı kilit — web girişiyle ortak sayaç (services/loginAttempts.js).
    if (await isLoginLocked(email)) {
      logSecurityEvent(EVENTS.LOGIN_ACCOUNT_LOCKED, { ip: req.ip, path: req.path, requestId: req.id });
      return res.status(429).json(LOCKED_BODY);
    }

    const user = await prisma.user.findUnique({ where: { email } });

    const hashToCompare = user?.passwordHash ?? DUMMY_HASH;
    const valid = await bcrypt.compare(password, hashToCompare);

    if (!user || !user.passwordHash || !valid) {
      await registerLoginFailure(email);
      return res.status(401).json({ error: 'E-posta veya şifre hatalı' });
    }
    await clearLoginFailures(email);

    const [subscription, restaurantProfile] = await Promise.all([
      prisma.subscription.findUnique({ where: { userId: user.id } }),
      user.role === 'RESTAURANT'
        ? prisma.restaurantProfile.findUnique({
            where: { userId: user.id },
            select: { id: true, status: true, rejectionReason: true, businessName: true, placeId: true },
          })
        : null,
    ]);
    const token = signToken(user.id);
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    logRequest({ req: { ...req, user }, page: 'Giriş', action: 'Email ile giriş yaptı' }).catch(() => {});
    res.json({ user: sanitizeUser(user), subscription, token, restaurantProfile });
  } catch (err) {
    next(err);
  }
}

// Oturum açmış kullanıcının kendi profilini + abonelik (+ restoransa profil) bilgisini döner.
// Mobil uygulama açılışında oturumu geri yüklemek (session restore) için çağrılır.
async function getMe(req, res) {
  const [subscription, restaurantProfile] = await Promise.all([
    prisma.subscription.findUnique({ where: { userId: req.user.id } }),
    req.user.role === 'RESTAURANT'
      ? prisma.restaurantProfile.findUnique({
          where: { userId: req.user.id },
          select: { id: true, status: true, rejectionReason: true, businessName: true, placeId: true },
        })
      : null,
  ]);
  res.json({ user: sanitizeUser(req.user), subscription, restaurantProfile });
}

// KVKK/hesap silme sırasında Firebase Authentication kaydını temizler (best-effort;
// DB kaynak-of-truth, bu yan sistemdir — mevcut S3 temizliğiyle aynı konvansiyon).
//
// DÜZELTME (#475): `req.user.googleId` her zaman Google OAuth `sub` değeridir
// (bkz. resolveTokenUser.js, authController login — hep `decoded.sub` yazılıyor).
// Firebase Authentication UID'si ise KENDİ ürettiği ayrı bir tanımlayıcıdır ve `sub`
// ile ASLA eşleşmez (ölçüldü: Firebase Console'da gerçek bir kullanıcının UID'si
// `v0Mt9g5W6MhNdqBqTi6JwAx5ecl2` — 28 haneli karışık dizi, Google `sub`'ın rakamlardan
// oluşan ~21 haneli biçiminden tamamen farklı). Eski kod bu yüzden HER ZAMAN
// `auth/user-not-found` alıyor, hatayı sessizce yutuyordu: "hesabımı sil" diyen hiçbir
// kullanıcının Firebase kaydı gerçekte silinmiyordu — KVKK açısından yerine getirilmemiş
// bir silme talebiydi ve bunu gösterecek hiçbir log yoktu.
//
// Doğru tanımlayıcı olmadığı için e-posta üzerinden aranır: Firebase'de e-posta
// benzersizdir ve Google Sign-In akışında Firebase kaydının e-postası Google
// hesabınınkiyle aynıdır. `googleId` yoksa (kullanıcı hiç Google ile bağlanmamış)
// Firebase'de zaten kayıt yoktur, hiç aranmaz.
async function deleteFirebaseAccount({ googleId, email }) {
  if (!googleId) return;
  try {
    const fbUser = await getAuth().getUserByEmail(email);
    await getAuth().deleteUser(fbUser.uid);
  } catch (err) {
    // Gerçekten Firebase kaydı yoksa (ör. e-posta hiç değişmemişse zaten beklenen
    // durum) sessiz; başka bir hata ise ARTIK GÖRÜNÜR — eskiden burası tamamen
    // sessizdi ve sorunun fark edilmemesinin sebebi de buydu.
    if (err?.code !== 'auth/user-not-found') {
      logger.warn('[deleteAccount] Firebase kullanıcısı silinemedi', { error: err.message });
    }
  }
}

// KVKK/hesap silme. DB satırları cascade ile silinir; ek olarak restoran galeri fotolarının
// S3 nesnelerini (orphan kalmasın diye) ve varsa Firebase kullanıcısını temizler.
async function deleteAccount(req, res, next) {
  try {
    // F6 — restoran ise galeri fotolarının S3 nesnelerini best-effort temizle (orphan önleme).
    // DB satırları user.delete ile cascade silinir; S3 nesneleri ayrıca temizlenmeli.
    if (s3.isS3Configured()) {
      const profile = await prisma.restaurantProfile.findUnique({
        where: { userId: req.user.id },
        select: { photos: { select: { url: true } } },
      });
      for (const p of profile?.photos ?? []) {
        const key = s3.keyFromUrl(p.url);
        if (key) s3.deleteObject(key).catch(() => {});
      }
    }

    logRequest({ req, page: 'Profil', action: 'Hesabını sildi' }).catch(() => {});
    // #525: web oturumları FK cascade ile de silinir; açık çağrı, cascade'e (ve migration'ın
    // uygulanmış olmasına) bağımlı kalmamak için.
    await revokeAllWebSessions(req.user.id, 'account_deleted');
    await prisma.user.delete({ where: { id: req.user.id } });
    await deleteFirebaseAccount({ googleId: req.user.googleId, email: req.user.email });
    res.json({ message: 'Account deleted' });
  } catch (err) {
    next(err);
  }
}

// E-posta doğrulama. Gelen ham token hash'lenip DB'deki (hash'li, süreli) token ile eşleştirilir;
// geçerliyse emailVerified=true yapılır ve token tüketilir (tek kullanımlık).
async function verifyEmail(req, res, next) {
  try {
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Token zorunlu' });

    const user = await prisma.user.findFirst({
      where: {
        emailVerificationToken: hashToken(token),
        emailVerificationExpiry: { gt: new Date() },
      },
    });

    if (!user) {
      return res.status(400).json({ error: 'Geçersiz veya süresi dolmuş doğrulama bağlantısı' });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpiry: null,
      },
    });

    // Doğrulama tamamlandı — hoş geldin maili (fire-and-forget).
    sendWelcomeEmail(user.email, user.displayName)
      .catch(e => logger.error('[EMAIL] Hoş geldin gönderilemedi', { error: e.message }));

    res.json({ message: 'E-posta başarıyla doğrulandı' });
  } catch (err) {
    next(err);
  }
}

// Doğrulama e-postasını yeniden gönderir (kullanıcı ilk maili kaçırırsa). Yeni token üretip
// eskisini geçersiz kılar.
async function resendVerification(req, res, next) {
  try {
    const user = req.user;

    if (user.emailVerified) {
      return res.status(400).json({ error: 'E-posta zaten doğrulanmış' });
    }

    // S14-B1: aynı adrese çok sık doğrulama maili göndermeyi engelle.
    if (await isEmailSendThrottled('verify', user.email)) {
      return res.status(429).json({ error: 'Çok fazla doğrulama e-postası talebi. Lütfen biraz sonra tekrar dene.' });
    }

    const rawVerificationToken = uuidv4();
    const emailVerificationExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerificationToken: hashToken(rawVerificationToken), emailVerificationExpiry },
    });

    // RESTAURANT bağlantısı web paneline (/panel/eposta-dogrula), USER mevcut akışa.
    sendVerificationEmail(user.email, user.displayName, rawVerificationToken, { role: user.role })
      .catch(e => logger.error('[EMAIL] Yeniden gönderim başarısız', { error: e.message }));

    res.json({ message: 'Doğrulama e-postası tekrar gönderildi' });
  } catch (err) {
    next(err);
  }
}

// Şifre sıfırlama talebi. Hesabın varlığını/türünü sızdırmamak için her durumda AYNI generic
// yanıtı döner (e-posta enumerasyonunu önler); yalnızca gerçekten email-provider hesabına mail atar.
async function forgotPassword(req, res, next) {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'E-posta zorunlu' });

    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    const GENERIC_MSG = { message: 'Eğer bu e-posta kayıtlıysa sıfırlama bağlantısı gönderildi' };
    // E-posta enumerasyonunu önle (S11-11): kayıtlı değil VEYA Google hesabı →
    // aynı generic yanıt, e-posta gönderme. Hesabın varlığını/türünü sızdırma.
    if (!user || user.authProvider !== 'email') {
      return res.json(GENERIC_MSG);
    }

    // S14-B1: aynı adrese çok sık sıfırlama maili göndermeyi engelle. Throttle aşımında da
    // AYNI generic yanıtı dön (enumerasyon/throttle durumunu sızdırma).
    if (await isEmailSendThrottled('pwreset', email)) {
      return res.json(GENERIC_MSG);
    }

    const rawResetToken = uuidv4();
    const passwordResetExpiry = new Date(Date.now() + 60 * 60 * 1000);

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordResetToken: hashToken(rawResetToken), passwordResetExpiry },
    });

    // #525: RESTAURANT/ADMIN bağlantısı web paneline (/panel/sifre-sifirla), USER mevcut
    // uygulama bağlantısına gider — karar emailService'te, rol buradan geçer.
    sendPasswordResetEmail(user.email, user.displayName, rawResetToken, { role: user.role })
      .catch(e => logger.error('[EMAIL] Şifre sıfırlama gönderilemedi', { error: e.message }));

    res.json({ message: 'Eğer bu e-posta kayıtlıysa sıfırlama bağlantısı gönderildi' });
  } catch (err) {
    next(err);
  }
}

// Şifre sıfırlamayı tamamlar. Ham token hash'lenip DB'deki süreli token ile eşleştirilir;
// geçerliyse yeni şifre bcrypt'le hash'lenir ve token tüketilir.
async function resetPassword(req, res, next) {
  try {
    const { token, password } = req.body;
    if (!token || !password) return res.status(400).json({ error: 'Token ve şifre zorunlu' });
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Şifre 8-128 karakter arasında olmalı' });
    }

    const user = await prisma.user.findFirst({
      where: {
        passwordResetToken: hashToken(token),
        passwordResetExpiry: { gt: new Date() },
      },
    });

    if (!user) {
      return res.status(400).json({ error: 'Geçersiz veya süresi dolmuş sıfırlama bağlantısı' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        passwordResetToken: null,
        passwordResetExpiry: null,
      },
    });

    // #525: şifre değişti → bu kullanıcının açık bütün web oturumları iptal (çalınmış bir
    // oturum, şifreyi değiştiren meşru sahibin elinden alınamaz olmasın). Mobil JWT'ler
    // kapsam dışı (ADR §8).
    // Dönüş değeri kullanılır: iptal düştüyse istemci "diğer oturumlar kapatıldı" demesin.
    const revoked = await revokeAllWebSessions(user.id, 'password_reset');
    // Yeni şifreyle giriş hemen mümkün olsun: eski başarısız deneme sayacı temizlenir.
    await clearLoginFailures(user.email);

    res.json({ message: 'Şifre başarıyla güncellendi', webSessionsRevoked: revoked !== null });
  } catch (err) {
    next(err);
  }
}

module.exports = { login, register, loginEmail, getMe, deleteAccount, verifyEmail, resendVerification, forgotPassword, resetPassword };
