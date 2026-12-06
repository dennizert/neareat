# Faz 2 — Kabul raporu (web paneli: admin web + 2FA)

Tarih: 2026-12-06 · Hazırlayan: is-analisti · Kaynaklar: #546–#556 test yorumları (2026-12-04), #559/#560/#561 hata kayıtları, PR #557/#558 düzeltme turu yorumları (2026-12-06), PR #562, `IS-EMRI.md` "Faz 2 kararları", koordinatörün `test/faz2-integration` doğrulaması (backend 134 suite / 2126 test, web 14 dosya / 208 test, lint/typecheck/build, iki audit temiz, gerçek Postgres 16 + Chromium ile backend E2E 22/22, web E2E 5/5 iki koşu).

## 0. ENGELLEYİCİ BULGU — düzeltme turu `feat/web-panel-faz2`'de YOK

PR #557, #558 ve #562 **2026-12-04 21:36'da, düzeltme turundan ÖNCE** `feat/web-panel-faz2`'ye birleştirilmiş (mergedBy: dennizert). Düzeltme turu commit'leri PR'lar kapandıktan sonra kaynak dallara itildiği için feat dalına girmedi:

| Commit | Dal | İçerik | feat'te mi |
|---|---|---|---|
| `0af2bb4` | `feat/admin-web-backend` | #559, #561, son etkin admin, atomik 2FA hakkı, `PASSWORD_REQUIRED`, `admin:create` boru, 415 levha… | **Hayır** |
| `60a1c57`, `f48628f` | `feat/admin-web-frontend` | #560, #554, #553, #551 notları, `MFA_REQUIRED` karşılama, typecheck | **Hayır** |
| `dedb492` | `test/faz2-e2e` | #560 onay adımını E2E'de KAPI yapan değişiklik | **Hayır** (ayrıca `test/faz2-integration` geçmişinde de yok — bkz. §2.8) |

Sonuç: `feat/web-panel-faz2` şu an **#559 güvenlik açığını ve #560 tek-tıkla-onay hatasını içeren** sürümdür. Bu dal bu hâliyle master'a birleştirilirse düzeltmelerin hiçbiri canlıya gitmez. Bu üç dal için `feat/web-panel-faz2`'ye **yeni PR** açılmalı (→ `proje-yoneticisi` / koordinatör).

## 1. Issue tablosu

| Issue | Konu | Test (12-04) | Düzeltme turu (12-06) | Karar | Koşul / yeniden test edilmeyen |
|---|---|---|---|---|---|
| #546 | TOTP 2FA çekirdeği, şifreli sır, kurtarma kodları | GEÇTİ | `0af2bb4`: AES-GCM etiketi 16 bayta sabit | **KOŞULLU KABUL** | Üretimde `MFA_ENCRYPTION_KEY` yokken açılmama yalnız birim testli; hesap silinince 2FA kaydının silinmesi test mühendisince doğrulanmadı |
| #547 | Kısa admin oturumu, 2FA kapısı, `ADMIN_WEB_ONLY` | GEÇTİ (kısmen) | `0af2bb4`: süresi dolmuş oturumda `badge-counts` 401 regresyon testi | **KOŞULLU KABUL** | 8 sa mutlak sınır gerçek zamanla denenmedi; `/panel/sifre-sifirla` bağlantısı yalnız birim; `ADMIN_WEB_ONLY=true` iken çerezli admin'in etkilenmediği doğrulanmadı; tek seferlik 500 gözlemi tekrarlanamadı, kaynağı bulunamadı |
| #548 | Admin web giriş + 2FA uçları | **KALDI** (#561) | `0af2bb4`: #561, atomik hak (O1), `PASSWORD_REQUIRED`, `MFA_CONFLICT`, iade kuralları | **KOŞULLU KABUL** | Düzeltmeler yalnız birim/integration + gerçek Redis'te geliştirici ölçümüyle doğrulandı; test mühendisi yeniden test ETMEDİ. Gerçek Resend ile e-posta kodu ve gerçek authenticator uygulaması denenmedi |
| #549 | Denetim kaydı, `/admin/seed` kaldırma, abonelik listesi | GEÇTİ (1 not) | `0af2bb4`: `admin:create` boru girdisi; son etkin admin kilidi | **KOŞULLU KABUL** | `admin:create` boru düzeltmesi ve "son etkin admin" yolu (askı + hesap silme) yalnız integration testli; `season-reset` hiç çalıştırılmadı (geri alınamaz — bilinçli) |
| #550 | PDF vergi levhası, içerik doğrulama, belge servisi | GEÇTİ | `0af2bb4`: PDF imzası ilk 1024 bayt; JSON levha ucu 415 `CERTIFICATE_UNSUPPORTED` | **KOŞULLU KABUL** | Tarayıcının PDF'i iframe içinde gerçekten çizmesi doğrulanmadı (headless'ta PDF görüntüleyici yok); eski türsüz kayıtta içerikten tür tespiti denenmedi; 415 yolu yalnız integration |
| #551 | Admin iskeleti, giriş, 2FA ekranları | GEÇTİ (2 not) | `60a1c57`: toast simgesi 20 px + tıklama geçirgen; kalan kod sayısı her zaman; `MFA_REQUIRED` karşılama | **KOŞULLU KABUL** | Toast ve kalan-kod düzeltmesi yalnız jsdom; gerçek authenticator (Google Authenticator vb.) ile QR okutma denenmedi; yalnız-klavye tam akış denenmedi |
| #552 | Metrikler, istatistik, job, loglar | GEÇTİ | — | **KABUL** | Alarm bandı ve tek bölüm hatası birim testli (ihlal üretilmedi); `season-reset` çalıştırılmadı |
| #553 | Başvuru onayları, levha görüntüleme, formda PDF | **KALDI** (#560) | `60a1c57`: iki adımlı onay; PDF simgesi 48 px | **KOŞULLU KABUL** | #560 gerçek Chromium'da E2E kapısıyla geçti (koordinatör). PDF simgesi düzeltmesi yalnız jsdom (CSS kuralı düzeyinde); PDF iframe gerçek çizimi doğrulanmadı |
| #554 | Kullanıcılar (askı) + şikâyetler | **KALDI** (rol ezilmesi) | `60a1c57`: URL en güncel parametrelerden kuruluyor | **KOŞULLU KABUL** | Düzeltme yalnız jsdom'da; gerçek tarayıcıda 300 ms içinde rol seçimi yeniden denenmedi |
| #555 | Yorum moderasyonu, yer talepleri, abonelikler | GEÇTİ | — | **KABUL** | 404 "zaten silinmiş" ve boş abonelik listesi metni görülmedi (düşük) |
| #556 | Admin web E2E yolculukları | Koordinatör: 5/5, iki koşu | `dedb492`: #560 onay adımı KAPI | **KOŞULLU KABUL** | Kriter "CI `web-e2e` job'ında yeşil" ve "3 ardışık soğuk koşu": CI'da birleşik dalda henüz koşmadı, yerelde 2 koşu yapıldı; `dedb492` feat dalında değil |
| #559 | 2FA'sız admin çerezi admin dışı uçlara erişiyor (güvenlik) | — | `0af2bb4`: izin listesi; diğer her uç 403 `MFA_REQUIRED`; son etkin admin silinemez | **KOŞULLU KABUL** | Yalnız birim/integration testli; güvenlik testçisinin gerçek ortamda yeniden testi YOK. **Master merge'ünden önce zorunlu** |
| #560 | Onay modalında ilk tık onay adımını atlıyordu | **KALDI** (#553 içinde) | `60a1c57` + E2E kapısı `dedb492` | **KABUL** | Gerçek Chromium'da kapı olarak geçti (koordinatör, iki koşu). Merge koşulu §0 |
| #561 | Admin IP sınırı 2FA uçlarını kilitliyor | — | `0af2bb4`: sınır yalnız şifre adımlarında; 429'da `code:'RATE_LIMITED'` | **KOŞULLU KABUL** | Yalnız integration testli (aynı IP'den 12 istek); test mühendisinin gerçek ortamda yeniden testi yok. E2E dosyaları hâlâ ≤8 istekle bölünmüş olduğu için E2E yeşili bunu kanıtlamaz |

RET verilen issue yok. Etiketler: `kabul` (#552, #555, #560), `kabul-kosullu` (#546, #547, #548, #549, #550, #551, #553, #554, #556, #559, #561). Aşılan `test-kaldi` etiketleri (#548, #553, #554) kaldırıldı; #559 ve #561'deki `test-bekliyor` yeniden test yapılana kadar bırakıldı.

**Kapanış notu:** Issue'lar kapatılmadı. #557/#558/#562 gövdelerindeki `Closes` satırları varsayılan dal dışına birleştiği için hiçbir şeyi kapatmaz. `feat/web-panel-faz2 → master` PR'ının **kendi gövdesine** şu satır yazılmalı: `Closes #546 #547 #548 #549 #550 #551 #552 #553 #554 #555 #556 #559 #560 #561` (her biri ayrı `Closes #n` olarak).

## 2. Gerçek ortamda doğrulanmamış kalanlar

1. **#559 izin listesi** — gerçek tarayıcı/çerezle bağımsız güvenlik yeniden testi yok (yalnız integration).
2. **#561 IP sınırı kapsamı** — gerçek ortamda "yeni admin: hatalı şifre + hatalı e-posta kodu + hatalı TOTP + çıkış + yeniden giriş" akışı yeniden koşulmadı.
3. **#554 rol ezilmesi** ve **#553 PDF simgesi** — yalnız jsdom.
4. **Gerçek authenticator** — testlerde TOTP RFC 6238 uygulamasıyla üretildi; gerçek telefon uygulamasıyla QR okutma denenmedi.
5. **Gerçek Resend** — admin e-posta kodu yakalanarak okundu; gerçek gönderim ve teslim denenmedi.
6. **PDF iframe gerçek görüntüleme** — headless Chromium'da PDF görüntüleyici yok; yalnız `src` ve yanıt başlıkları (CSP `frame-ancestors 'self'`, `nosniff`) doğrulandı. Gerçek Chrome/Safari/Firefox'ta görüntüleme denenmeli.
7. **Üretimde `MFA_ENCRYPTION_KEY` yokken açılmama** — yalnız birim testli.
8. **`dedb492` (#560 E2E kapısı)** — koordinatörün doğruladığı `test/faz2-integration` (4e9fc2d) git geçmişinde bu commit yok. Kapı doğrulaması ayrı bir çalışma kopyasında yapıldıysa sorun yok; ama bu commit'in feat dalına girmesi gerekiyor ve CI'da koşmadı.
9. **CI'da birleşik dal** — `web-e2e`, `backend-e2e` ve `web-audit` düzeltmeli birleşik dalda GitHub Actions'ta henüz koşmadı.

## 3. Açık riskler

| Risk | Önem | Hafifletme / sahip |
|---|---|---|
| Düzeltme turu feat dalında yok (§0); mevcut feat master'a giderse #559 açığı canlıya çıkar | **Yüksek** | Üç dal için yeni PR → feat; merge'den sonra feat'in `0af2bb4`, `60a1c57`, `dedb492` içerdiği `git merge-base --is-ancestor` ile doğrulanmalı → koordinatör |
| `MFA_ENCRYPTION_KEY` girilmeden deploy → üretim AÇILMAZ | **Yüksek** | §4 ön koşul 1 → kullanıcı |
| `MFA_ENCRYPTION_KEY` ileride değişirse mevcut 2FA kayıtları çözülemez | Orta | Kurtarma kodları çalışır; çözüm `admin:mfa-reset`. Anahtar parola yöneticisinde saklanmalı → kullanıcı |
| Tek admin hesabı: telefon + kurtarma kodları birlikte kaybolursa panel erişimi yalnız Railway kabuğundan | Orta | Kullanıcı kararı (Faz 2 kararları). `docs/ADMIN_OPERASYON.md` |
| Mobil admin Bearer yolu 2FA'sız (ADR-001 #21) | Orta | Faz 4'te `ADMIN_WEB_ONLY=true` |
| O3 (güvenlik raporu) | — | Faz 4'e devredildi (IS-EMRI.md) |
| AAD ile sırrın kullanıcıya bağlanması yapılmadı (inceleme 6) | Düşük | Derinlemesine savunma; `v2` biçim + veri taşıma gerekir → ileride |
| #547: süresi dolmuş oturumda tek seferlik 500 (test modunda, Redis yok) | Düşük | Tekrarlanamadı; E2E `adminIdle` yakalar. Canlıda Sentry'de izlenmeli → `izleme-ve-destek-uzmani` |
| Redis kapalıyken 2FA hata sayacı replika belleğinde | Düşük | Belgelendi; tek replika şu an |
| #563 ve #564 birbirinin CI'ını kırıyor (#563'te `backend-audit` kırmızı, #564'te `backend-test` kırmızı) | Düşük | İkisi art arda birleştirilmeli; ikincisi master'la güncellenip CI yeşil görüldükten sonra |

## 4. Canlıya çıkış ön koşulları

1. **Kullanıcı: Railway'e `MFA_ENCRYPTION_KEY` girilir** (`openssl rand -base64 32` ya da 64 karakter hex; 32 bayta çözülmeli). **Girilmeden merge edilirse üretim AÇILMAZ** (master'a push otomatik deploy). Değer parola yöneticisinde saklanmalı.
2. `ADMIN_SEED_SECRET` Railway'den **silinebilir** (`/admin/seed` ucu kaldırıldı; tutmanın faydası yok).
3. `ADMIN_WEB_ONLY` **girilMEZ** (Faz 4'e kadar mobil admin çalışmalı).
4. Düzeltme turu feat dalına girmiş olmalı (§0) ve feat→master PR'ında CI'ın tamamı yeşil olmalı (`web-e2e`, `backend-e2e`, `web-audit` dahil).
5. #559 ve #561 için `performans-ve-guvenlik-testcisi` / `test-muhendisi` yeniden testi geçmeli (feat dalı üzerinde, master merge'ünden önce).
6. Admin hesabının e-posta adresine erişilebiliyor olmalı (ilk web girişinde e-posta kodu gönderilir) — kullanıcı kararı: erişilebilir.
7. Prisma migration'ları `npm start`'ta otomatik uygulanır; ek elle adım yok.

## 5. Merge sırası önerisi

1. **#563** ve **#564** → master, art arda (ikincisini master'la güncelleyip CI yeşilini görerek). Faz 2'den bağımsız; feat→master PR'ının CI'ını yeşile çekmek için önce gelmeli.
2. `feat/web-panel-faz2`'yi master'la güncelle.
3. Yeni PR'lar → `feat/web-panel-faz2`, şu sırayla: **backend (`feat/admin-web-backend`, `0af2bb4`) → web (`feat/admin-web-frontend`, `60a1c57`+`f48628f`) → E2E (`test/faz2-e2e`, `dedb492`)**. (Asıl #558 → #557 → #562 zaten birleşmiş durumda.)
4. #559/#561 yeniden testi (ön koşul 5).
5. Railway'e `MFA_ENCRYPTION_KEY` (ön koşul 1).
6. `feat/web-panel-faz2 → master` PR'ı, gövdesinde `Closes` satırlarıyla; CI tamamen yeşilse birleştirme **kullanıcı onayıyla**.

## 6. Canlıda davranış değişiklikleri

- **Admin web girişi 2FA zorunlu:** `/panel/admin/giris` → şifre → (ilk kez) e-posta kodu + QR + ilk TOTP + 10 kurtarma kodu; sonraki girişlerde TOTP ya da kurtarma kodu.
- Admin web oturumu 30 dk boşta / 8 sa mutlak; restoran oturumu değişmez.
- 2FA'sı tamamlanmamış admin çereziyle oturum/çıkış/2FA uçları dışındaki her uç 403 `MFA_REQUIRED`.
- **`POST /api/admin/seed` → 404**; yeni admin yalnız `npm run admin:create` (Railway kabuğu).
- 2FA sıfırlama yalnız `npm run admin:mfa-reset` (Railway kabuğu); web'den sıfırlama yok.
- Son etkin admin askıya alınamaz ve hesabı silinemez (400 `LAST_ACTIVE_ADMIN`).
- Admin şifre adımında IP sınırı 10/15 dk; 2FA adımları oturum 5 / hesap 10 hata sınırında.
- Vergi levhası PDF kabul ediliyor (web formu + mobil); 5 MB üst sınır; içerik-tür uyuşmazlığı 400.
- Admin işlemleri `ADMIN_ACTION` güvenlik olayı + `UserLog` ile denetleniyor.
- **Mobil admin aynen çalışır** (Bearer yolu, `ADMIN_WEB_ONLY` kapalı); mobil levha JSON ucu aynı `{ data }` gövdesini döner.

## 7. Deploy sonrası duman testi

`admin:create` gerekmez — mevcut admin ilk web girişinde 2FA'yı kurar.

1. `GET /health` → 200; Railway logunda `MFA_ENCRYPTION_KEY` hatası yok.
2. `POST /api/admin/seed` → 404.
3. Mobil uygulamada admin girişi + İstatistik sekmesi açılıyor (Bearer yolu).
4. Restoran web girişi (`/panel/giris`) ve restoran paneli Faz 1'deki gibi çalışıyor; restoran giriş sayfasında admin bağlantısı yok.
5. `/panel/admin/giris` → şifre → gerçek e-posta kodu gelir (Resend) → **gerçek authenticator** ile QR okut → ilk kod kabul → 10 kurtarma kodu görünür, `.txt` indirilir ve güvenli yere kaydedilir.
6. Çıkış → yeniden giriş → TOTP ile panel. Hesap güvenliği sayfasında kalan kurtarma kodu sayısı 10.
7. 2FA adımında beklerken başka sekmede `/api/auth/me` → 403 `MFA_REQUIRED` (#559).
8. Metrikler sayfası açılıyor; menü rozetleri geliyor.
9. Bekleyen bir başvuru varsa İncele → levha (PDF ise gerçek tarayıcıda iframe içinde görünür) → ilk "Onayla" yalnız onay adımını açar (#560). Gerçek onay istenmiyorsa "Geri".
10. Kullanıcılar: arama yaz + 300 ms içinde rol değiştir → rol korunur (#554).
11. Loglar sayfasında az önceki işlemler (`Vergi levhasını görüntüledi` vb.) görünür.
12. Sentry'de yeni 5xx yok (özellikle oturum süresi dolumunda `badge-counts`).
