# Faz 1 — Kabul raporu (web paneli: oturum + restoran paneli)

Tarih: 2026-11-29 · Hazırlayan: is-analisti · Kaynaklar: issue #524–#533/#536/#537 test yorumları, PR #534/#535/#538/#539/#540/#541, `IS-EMRI.md` "Kullanıcı kararları".

## 1. Issue tablosu

| Issue | Konu | Test | Düzeltme turu | Karar | Koşul / not |
|---|---|---|---|---|---|
| #524 | Web oturumu (giriş/Google/oturum/çıkış) | GEÇTİ | #541: hesap kilidi, authLimiter kapsamı | **KOŞULLU KABUL** | Gerçek Google belgesiyle `/web/google` denenmedi |
| #525 | CSRF + Origin, CORS, sıfırlama, oturum iptali | GEÇTİ | #541: yabancı origin 500 → 403 `CORS_REJECTED` | **KABUL** | Hesap silmede iptal yalnızca integration testli |
| #526 | `/panel` servisi, CSP, build, CI | GEÇTİ | — | **KOŞULLU KABUL** | Railway (Nixpacks) build'inin `web/dist` üretmesi doğrulanmadı |
| #527 | Giriş/Google/sıfırlama/çıkış ekranları | GEÇTİ | #540: çıkış hatası, güvenlik hata metni, doğrulama ekranı | **KOŞULLU KABUL** | Gerçek GIS girişi ve doğrulama ekranı gerçek backend'le denenmedi |
| #528 | Başvuru (5 adım) + durum | GEÇTİ | #541: web kaydı JWT döndürmüyor; doğrulama e-postası | **KOŞULLU KABUL** | Başvuru → e-posta → doğrulama → panel zinciri uçtan uca koşulmadı |
| #529 | Genel bakış, rezervasyonlar, doluluk, bildirimler | GEÇTİ | #540: koltuk alanı ilk kare, görünmez sekmede yoklama durur | **KABUL** | — |
| #530 | Bilgiler, kapasite, saatler, menü, foto | GEÇTİ (foto hariç) | #540 + #541: abonesiz restoran kapasite kaydedebiliyor | **KOŞULLU KABUL** | Gerçek S3 yüklemesi doğrulanmadı; S2 gereği foto "yakında" kalır |
| #531 | İskelet, kabuk, API, korumalı yönlendirme | GEÇTİ | #540: bootstrap hata ekranı, CSRF-retry 401 | **KABUL** | — |
| #532 | Yorum yanıtı, indirim, kampanya, analitik, rapor | GEÇTİ | #541: rapor önbelleği + `aiRateLimit`, "Premium" metni | **KABUL** | Rapor yükleniyor/hata durumu yalnızca birim testli |
| #533 | Web E2E yolculuğu | GEÇTİ (yerel 1/1) | — | **KABUL** | GitHub Actions `web-e2e` PR #539'da **yeşil** (run 46267932023) |
| #536 | Duyuru kapısı (güvenlik, yüksek) | integration 7 test | master'da (PR #538), canlıda | **KOŞULLU KABUL** | Test mühendisinin bağımsız yeniden testi kayıtlı değil |
| #537 | Google bağlama web oturumlarını iptal etmiyor | `test-bekliyor` | #541 madde 1 | **KOŞULLU KABUL** | Test mühendisi yeniden testi master merge'ünden önce |

RET verilen issue yok. Etiketler: `kabul` (#525, #529, #531, #532, #533), `kabul-kosullu` (#524, #526, #527, #528, #530, #536, #537).

**Kapanış notu:** Issue'lar kapatılmadı. `feat/web-panel-faz1`'e yapılan merge'ler `Closes` satırını tetiklemez. GitHub yalnızca varsayılan dala (`master`) birleşen PR'ın kendi gövdesine bakar. Bu yüzden `feat/web-panel-faz1 → master` PR'ının gövdesine `Closes #524 #525 #526 #527 #528 #529 #530 #531 #532 #533 #537` satırları yazılmalı. #536 zaten kapalı.

## 2. Gerçek ortamda doğrulanmamış kalanlar

1. **E-posta doğrulaması uçtan uca:** gerçek Resend ile başvuru → e-posta → `/panel/eposta-dogrula` → panel. Mevcut doğrulanmamış restoranın web'e ilk girişte engelleyici ekranı görmesi ve "yeniden gönder" adımları da buna dahil.
2. **Gerçek Google girişi:** web istemci kimliği ve OAuth origin ile GIS belgesi. #537 senaryosu da gerçek Google'la denenmedi.
3. **Gerçek S3 foto yüklemesi:** CORS kuralı uygulanmadı, özellik kapalı.
4. **Railway build/deploy:** Nixpacks `npm run build` çalıştırıyor mu, `VITE_GOOGLE_WEB_CLIENT_ID` build sırasında okunuyor mu, `/panel` 200 dönüyor mu. Root Directory ayarı da doğrulanmadı.
5. **Birleşik dalda web-e2e:** `web-e2e` yalnızca #539 dalında koştu. #541'in e-posta kapısıyla birlikte koşmadı. Tohum doğrulanmış hesap kullandığı için geçmesi bekleniyor, feat→master PR'ının CI'ı bunu gösterecek.
6. **`web-audit` job'ı:** yalnızca master PR'larında tetikleniyor. İlk koşusu feat→master PR'ında görülecek.
7. **Üretimde `PUBLIC_WEB_ORIGIN` yokken açılışın durması:** yalnızca birim testli.

## 3. Açık riskler

| Risk | Önem | Hafifletme / sahip |
|---|---|---|
| Doğrulanmamış mevcut restoranlar web panelinde kilitlenir | Orta | Beklenen davranış (kullanıcı kararı); mobil etkilenmez. Canlıya çıkış duyurusunda belirtilmeli → `proje-yoneticisi` |
| E-posta bazlı hesap kilidi, başkasının hesabını 15 dk kilitlemeye izin verir (web + **mobil** giriş) | Düşük-orta | Süre kısa, şifre sıfırlama açık. İzleme: `ACCOUNT_LOCKED` sayısı → `izleme-ve-destek-uzmani` |
| Kararsız (flaky) testler: soğuk koşuda admin, social-extended, webAuth, webCsrf | Düşük | Kök neden doğrulanmadı. Ayrı issue önerilir → `test-otomasyon-muhendisi` |
| Gelecek tarihli rezervasyona katılım işaretlenebiliyor (mevcut mobil davranışı) | Düşük | Kapsam dışı. Ayrı backlog kalemi önerilir |
| Nixpacks build'i web paketini derlemezse `/panel` 503 döner | Orta | API etkilenmez. İlk deploy'da duman testi yapılmalı |

## 4. Canlıya çıkış ön koşulları (kullanıcının yapacakları)

- [x] Railway `PUBLIC_WEB_ORIGIN` (girildi).
- [ ] **Google Cloud:** mevcut OAuth web istemcisine `PUBLIC_WEB_ORIGIN` değerini "Authorized JavaScript origins" olarak eklemek.
- [ ] **Railway env:** `VITE_GOOGLE_WEB_CLIENT_ID` (build sırasında okunur, mevcut web istemci kimliği); gerekiyorsa `ALLOWED_ORIGINS`. İsteğe bağlı olanlar: `LOGIN_FAIL_MAX` (10), `LOGIN_FAIL_LOCK_SECONDS` (900). Resend env'leri (`RESEND_API_KEY`, `EMAIL_FROM`, `TOKEN_HASH_SECRET`) zaten var olmalı, yeni değil.
- [ ] **S3 CORS** (zorunlu değil, Faz 1'i engellemez): `neareat-backend/web/deploy/s3-cors.example.json` dosyasındaki `_aciklama` alanı silinir, `<PUBLIC_WEB_ORIGIN>` yerine gerçek değer yazılır ve kural foto deposuna uygulanır. Ardından `VITE_PHOTO_UPLOAD_ENABLED=true` ile yeniden build alınır. O zamana kadar foto ekranı "yakında" gösterir.
- [ ] Faz merge onayı (K10).

## 5. Canlıya çıkınca beklenen davranış değişiklikleri

1. `https://<origin>/panel` restoran web panelini açar. Mobilde web'e hiçbir referans yoktur (K7).
2. **E-postası doğrulanmamış restoranlar** web'de engelleyici doğrulama ekranı görür ve doğrulayana kadar `403 EMAIL_NOT_VERIFIED` alır. Mobil (Bearer) yol etkilenmez. Yeni başvurular doğrulama e-postası alır.
3. **Hesap kilidi:** aynı e-postayla 10 başarısız giriş 15 dk boyunca `429 ACCOUNT_LOCKED` döndürür. Kilit web ve mobil e-posta girişini birlikte kapsar. Olmayan hesapta da aynı yanıt döner.
4. authLimiter artık yalnızca kimlik bilgisi alan POST uçlarında. `GET /me`, `/web/session` ve çıkış uçları genel limiter'a bağlı.
5. İzinsiz origin artık 500 yerine **403 `CORS_REJECTED`** alır. Sentry ve 5xx alarmı daha az gürültü üretir.
6. Web kaydı (Origin'li) yanıtında JWT yok. Mobil kayıt sözleşmesi aynı.
7. Abonelik kapısı yalnızca rezervasyon kabulünün açılmasında (false→true) uygulanır. Abonesiz restoran kapasite ve diğer bilgileri kaydedebilir. Bu mobil Info ekranı için de geçerli.
8. Backend mesajlarında "Premium üyelik" yerine "aktif abonelik" yazar (mobil `code` alanına baktığı için bundan etkilenmez).
9. Rapor ucu restoran başına günde bir kez AI üretir (önbellek) ve `aiRateLimit`'e tabidir.
10. Doğrulanmamış hesapta Google bağlama şifreyi ve bütün web oturumlarını iptal eder. Doğrulanmış hesapta şifre korunur.
11. Yeni cron (03:30, `withCronLock`): süresi dolmuş web oturumlarını temizler. Bildirim sayacı yoklaması oturumu canlı tutmaz (72 sa boşta kalınca çıkış).
12. (Zaten canlıda, #538) Onaysız ya da abonesiz restoran duyuru yayınlayamaz. Favorileyenlere giden duyuru bildirimi günde 1 ile sınırlı.

## 6. Master'a merge sırası önerisi

1. #537'nin test mühendisi tarafından yeniden test edilmesi (bu da kısa bir duman testi; ayrıca #536 için PENDING hesapla `PUT /announcement` → 403).
2. `feat/web-panel-faz1` ← **#541** (backend), ← **#540** (frontend), ← **#539** (E2E). Bu üçü `test/faz1-integration`'da birlikte yeşil. #539 en son birleşirse web-e2e e-posta kapısıyla aynı dalda koşar.
3. `feat/web-panel-faz1 → master` PR'ı: gövdesinde §1'deki `Closes` satırları olmalı. CI'da bütün job'lar, birleşik dalda `web-e2e` ve `web-audit` dahil, yeşil olmalı.
4. Kullanıcının faz merge onayı (K10), ardından master merge'ü ve Railway otomatik deploy'u.
5. Deploy sonrası duman testi: `/panel` 200, e-posta ile giriş, gerçek Google girişi, doğrulanmamış restoranda doğrulama e-postası, bir rezervasyon onayı.
