# Admin operasyon komutları (Faz 2)

Bu komutlar **yalnızca sunucu kabuğundan** çalışır (Railway → servis → "Shell", ya da
`railway run` / `railway ssh`). HTTP karşılıkları **yoktur** ve bilinçli olarak eklenmemelidir:
2FA'yı sıfırlamak ya da admin oluşturmak internetten yapılabilen bir işlem olmamalı.

## `admin:mfa-reset` — 2FA'yı sıfırla

Admin telefonunu **ve** kurtarma kodlarını birlikte kaybettiyse:

```bash
npm run admin:mfa-reset -- admin@ornek.com
```

- ADMIN hesabının 2FA kaydını (şifreli sır + kurtarma kodları) siler.
- Hesabın **bütün web oturumlarını** iptal eder.
- `ADMIN_MFA_RESET` güvenlik olayı yazar (stdout + Sentry).
- Admin bir sonraki web girişinde 2FA'yı baştan kurar (şifre → e-posta kodu → QR → ilk kod).
- Hesap ADMIN değilse ya da yoksa **hiçbir şey değiştirmez**.

Çıkış kodları: `0` başarı · `1` kullanım hatası · `2` hesap yok / ADMIN değil · `3` beklenmeyen hata
(ya da oturumlar iptal edilemedi — loglara bakın).

`MFA_ENCRYPTION_KEY` değiştirildiyse mevcut 2FA kayıtları çözülemez (panel "2FA doğrulanamadı"
der, kurtarma kodları çalışmaya devam eder). Çözüm bu komuttur.

## Hesap kilidini kaldırma (2FA / şifre hata sınırı)

15 dakikada 10 hatalı 2FA ya da şifre denemesi hesabı 15 dakika kilitler (429 `ACCOUNT_LOCKED`).
En güvenli yol beklemektir. Acil durumda kilidi Redis'ten kaldırabilirsiniz:

```bash
redis-cli DEL "login-fail:admin@ornek.com"   # şifre / genel hesap kilidi (e-posta küçük harf)
redis-cli DEL "mfa-fail:<kullanıcı-id>"       # 2FA hata sayacı
```

Redis erişilemezken sayaç **süreç belleğinde** tutulur (replika başına); o durumda kilit yalnızca
süre dolunca ya da servis yeniden başlatılınca kalkar. Redis sağlıklıyken bellek sayacı kullanılmaz.

## `admin:create` — yeni admin

Kaldırılan `POST /api/admin/seed` ucunun yerine:

```bash
npm run admin:create -- admin@ornek.com "Görünen Ad"
```

- Şifre **argümanda alınmaz** (komut geçmişine düşmesin); iki kez, ekrana yansımadan sorulur.
  Betikten çağırmak için iki satır borulanabilir: `printf '%s\n%s\n' "$PW" "$PW" | npm run admin:create -- …`
  (girdi eksikse açık hata ve çıkış kodu 1).
- Şifre 8-128 karakter. E-posta zaten kayıtlıysa hata verir, hiçbir şey değiştirmez.
- Hesap `ADMIN`, e-postası doğrulanmış olarak açılır; `ADMIN_CREATED` güvenlik olayı yazılır.
- İlk web girişinde 2FA kurulur.

Çıkış kodları: `0` başarı · `1` kullanım/girdi hatası · `2` e-posta kayıtlı · `3` beklenmeyen hata.

## İlgili ortam değişkenleri

| Değişken | Varsayılan | Not |
|---|---|---|
| `MFA_ENCRYPTION_KEY` | — | **Üretimde zorunlu**; yoksa sunucu açılmaz. `openssl rand -base64 32`. |
| `WEB_SESSION_ADMIN_IDLE_MINUTES` | 30 | Admin web oturumu boşta kalma süresi. |
| `WEB_SESSION_ADMIN_ABSOLUTE_HOURS` | 8 | Admin web oturumu mutlak süre. |
| `MFA_FAIL_MAX` / `MFA_FAIL_WINDOW_SECONDS` | 10 / 900 | Hesap başına 2FA hata sınırı → hesap kilidi. |
| `ADMIN_WEB_ONLY` | `false` | Faz 4'te `true`: mobil (Bearer) admin istekleri 403. |
