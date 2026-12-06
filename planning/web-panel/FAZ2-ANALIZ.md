# FAZ 2 ANALİZİ — Admin paneli web (2FA, kısa oturum, denetim kaydı)

Tarih: 2026-11-30 · Yazan: `is-analisti` · Girdi: `IS-EMRI.md` (Faz 2, "Kullanıcı kararları", "Faz 2 — Faz 1'den devreden maddeler"), `ADR-001.md` (#4, #5, #9, #21, §3, §5), `FAZ1-KABUL.md` (§2-§3), `tasarim/admin-*.html`, `tasarim/giris.html`, `tasarim/BILESENLER.md`, `routes/admin.js`, `routes/logs.js`, `routes/webhooks.js`, `controllers/adminController.js`, `services/adminService.js`, `controllers/placeRequestController.js`, `middleware/webSession.js`, `services/webSessionService.js`, `services/emailService.js`, mobil `screens/admin/*`, `services/admin.ts`.

Bağlayıcı çerçeve:
- Admin bölümü **aynı SPA'da** (`neareat-backend/web/`), `/panel/admin/*` altında; aynı origin, aynı `__Host-eatlas_sid` çerezi, aynı CSRF + Origin kuralları (ADR #1-#5). Ayrı paket ya da ayrı alan adı yok.
- Admin girişi restoran girişinden **ayrı uç** (`/api/admin/login/web*`, ADR §3) ve ayrı sayfa (`/panel/admin/giris`). Restoran giriş ekranında admin bağlantısı yok.
- TOTP 2FA zorunlu, sır AES-256-GCM ile şifreli, 10 kurtarma kodu, kayıt şifre + e-posta koduyla (ADR #9). Admin oturumu 30 dk boşta / 8 saat mutlak (ADR #4).
- `requireAdmin` route seviyesinde kalır (S22-1). 2FA kapısı da route/middleware seviyesindedir, servise girmez.
- **Mobil admin bu fazda kalır** ve değişmez: Bearer JWT ile `/api/admin/*` aynen çalışır (ADR #21). `ADMIN_WEB_ONLY` bayrağı bu fazda yazılır ama **kapalı** gelir; açılması Faz 4'tür.
- Mobil kod bu fazda değişmez; mobil uç sözleşmeleri ve hata gövdeleri aynen kalır. Bu kural bütün issue'lar için geçerlidir.

---

## 1. Kullanıcı türleri

| Tür | Bu fazda ne yapar |
|---|---|
| Admin (ilk kez web'e giren) | Şifreyle girer → e-posta kodu → authenticator uygulamasına QR'ı ekler → ilk TOTP ile doğrular → 10 kurtarma kodunu bir kez görür → panele girer. |
| Admin (kayıtlı) | Şifre → TOTP (ya da kurtarma kodu) → panel. 30 dk işlem yapmazsa ya da 8 saat dolunca yeniden giriş. |
| Admin (cihazını kaybetmiş) | Kurtarma koduyla girer → 2FA'yı yeniden kurar ya da kodları yeniler. Kodlar da yoksa: operasyon komutuyla sıfırlama (§3-D). |
| Admin (mobil) | Faz 4'e kadar mobil admin ekranlarını 2FA'sız kullanmaya devam eder (bilinen, kabul edilmiş açık — ADR #21, §8 risk). |
| Restoran, USER | Admin uçlarına çerezle de Bearer'la da erişemez (403). `/panel/admin/*` sayfalarına giremez. |

## 2. Admin işlemleri ↔ web karşılığı

Kaynak: `routes/admin.js` (+ admin'e özel olup başka router'da duran `GET /api/logs`, `GET /webhooks/google-play/last`). "Denetim" sütunu §5'teki kaydı gösterir: **Y** = yazma işlemi, her zaman kaydedilir; **H** = hassas okuma, kaydedilir; **—** = kaydedilmez.

| Mevcut uç | Mobil karşılığı | Web ekranı (tasarım) | Denetim | Not |
|---|---|---|---|---|
| `POST /admin/seed` | Yok (servis fonksiyonu var, hiçbir ekran çağırmıyor) | Yok | Y | Kaldırılması öneriliyor, §6. |
| `POST /admin/login` | Admin giriş | Yok (web `login/web` kullanır) | — (mevcut `AUTH_FAILED`/`ADMIN_LOGIN_LOCKED` kalır) | Mobil için aynen kalır. |
| `GET /admin/stats` | İstatistik sekmesi | Metrikler → "Platform" kartları (`admin-metrikler.html`) | — | `activePremium` adı korunur, web'de "aktif abonelik" diye etiketlenir. |
| `GET /admin/metrics` | Yok | Metrikler → "İstek ve altyapı", "Günlük dış servis maliyeti", alarm bandı | — | Replika başına (S16-2): ekranda "bu değerler tek sunucu kopyasına aittir" notu. |
| `GET /admin/analytics/summary` | Yok | Metrikler → huni özeti bölümü (tasarımda yok, mevcut kart/tablo bileşeniyle) | — | |
| `GET /admin/restaurants?status=` | Bekleyen/Onaylı/Reddedilen sekmeleri | Restoran onayları (3 sekme, sayfalı) | — | |
| `GET /admin/restaurants/:id` | Restoran detay | İnceleme modalı | — | |
| `GET /admin/restaurants/:id/certificate` | Levha görüntüleme (yalnızca resim) | İnceleme modalında levha önizleme: JPG/PNG resim, **PDF gömülü görüntüleyici** + "yeni sekmede aç / indir" | **H** | PDF, §3-F. |
| `POST /admin/restaurants/:id/approve` | Onayla | Onay modalı | Y | Onay 30 günlük trial başlatır (mevcut, best-effort). |
| `POST /admin/restaurants/:id/reject` | Reddet (neden zorunlu) | Red modalı (neden zorunlu) | Y | |
| `GET /admin/users?search&role&page` | Yok (mobilde kullanıcı listesi yok) | Kullanıcılar (`admin-kullanicilar.html`): arama, rol filtresi, sayfalama | — | Tasarımdaki "durum" filtresi istemci tarafında, yalnızca o sayfada (sunucu desteklemiyor; §9). |
| `POST /admin/users/:id/suspend` · `unsuspend` | Yok (yalnız şikâyetten askı) | Kullanıcılar → askıya al / etkinleştir modalı | Y | Askı web oturumlarını iptal eder (mevcut). Kendini askıya alamaz (mevcut 400). |
| `GET /admin/reviews` | Yok | Yorum moderasyonu: son 50 yorum (tasarım yok) | — | Bayrak sistemi yok, "son yorumlar" listesi (mevcut davranış). |
| `DELETE /admin/reviews/:id` | Yok | Yorum moderasyonu → sil (onay modalı) | Y | Bugün UserLog'a yazılmıyor; Faz 2'de yazılır. |
| `GET /admin/reports?status` | Şikâyetler sekmesi | Şikâyetler (tasarım yok): Bekleyen / Tümü | — | |
| `PUT /admin/reports/:id` `{action,actionNote}` | Askıya al / uyar / geçersiz | Şikâyet detayı → 3 işlem + not | Y | Bugün UserLog'a yazılmıyor; Faz 2'de yazılır. |
| `POST /admin/jobs/friend-suggestions/run` | İstatistik → buton | Metrikler → Joblar (onay modalı) | Y | |
| `POST /admin/jobs/notification-cleanup/run` | Yok | Metrikler → Joblar | Y | Veri siler (eski bildirimler) — modalda belirtilir. |
| `POST /admin/jobs/season-reset/run` | Yok | Metrikler → Joblar, **ek onay** (işlem adını yazdırma) | Y | `force=true`: herkesin yıldızını düşürür, geri alınamaz. |
| `GET /admin/place-requests?status&page` | Yer talepleri sekmesi | Yer talepleri (tasarım yok) | — | |
| `PATCH /admin/place-requests/:id/review` | İncelendi | Yer talepleri → "İncelendi" | Y (mevcut UserLog) | |
| `GET /api/logs?…` | Loglar ekranı | Loglar (`admin-loglar.html`): e-posta, tarih filtresi, daha fazla yükle, CSV | — | CSV o an yüklenmiş satırlardan istemcide üretilir. Tasarımdaki "seviye" ve "istek kimliği" sütunlarının verisi `UserLog`'da yok → gösterilmez (§9). |
| `GET /webhooks/google-play/last` | Yok | Abonelikler sayfasında "son Play bildirimi" satırı | — | Teşhis amaçlı. |
| **Yeni** `GET /api/admin/subscriptions` | Yok | Abonelikler: liste (restoran, sağlayıcı, durum, bitiş) — Faz 3'te iyzico alanlarıyla dolar | — | ADR §3 "Faz 2'de iskelet". |
| **Yeni** `/api/admin/login/web*` | Yok | Admin giriş + 2FA ekranları | Y (giriş olayları) | §3. |

## 3. Ana akışlar

### A. İlk giriş ve 2FA kaydı
1. Admin `/panel/admin/giris`'te e-posta + şifre girer → `POST /api/admin/login/web`. Mevcut admin kilidi (`adminLoginLimiter` + hesap kilidi) uygulanır. Başarıda oturum açılır, `mfaVerifiedAt = null`.
2. `GET /api/auth/web/session` → `mfa: 'enroll'` (AdminMfa kaydı yok ya da etkin değil). Panel kayıt ekranına yönlendirir; admin bu durumda başka hiçbir admin ucunu çağıramaz.
3. "Kodu gönder" → `enroll/start` admin e-postasına 6 haneli, 10 dk geçerli, tek kullanımlık kod gönderir.
4. Kod girilir → `enroll/confirm` doğrular, sırrı üretir, şifreli saklar (henüz etkin değil) ve `otpauth://` URI'sini **bir kez** döner. Panel QR'ı tarayıcıda çizer ve elle girilebilir anahtarı gösterir.
5. Authenticator'daki ilk kod girilir → `enroll/activate` kaydı etkinleştirir, oturumu `mfaVerifiedAt = now` yapar, **oturum kimliğini yeniler** ve 10 kurtarma kodunu **bir kez** döner.
6. Panel kodları gösterir ("kopyala", "indir .txt", "kaydettim" onay kutusu); onay işaretlenmeden panele geçilmez. Sayfa yenilenirse kodlar bir daha gösterilmez (yeniden üretmek için §3-C).

### B. Sonraki girişler
1. Şifre → oturum `mfa: 'required'`.
2. TOTP ekranı: 6 hane. "Kurtarma kodu kullan" bağlantısı aynı adımda kurtarma kodu girişine geçer.
3. `POST /api/admin/login/web/mfa` başarıda oturum kimliğini yeniler, `mfaVerifiedAt` yazar. Aynı oturumda 5 hatalı denemede oturum silinir, kullanıcı baştan şifre girer.
4. Kurtarma koduyla girişte kod tüketilir; panel "N kurtarma kodunuz kaldı" uyarısı gösterir (≤3 kaldıysa kalıcı uyarı).

### C. Hesap güvenliği (oturum içinde, 2FA doğrulanmışken)
- **Kurtarma kodlarını yenile:** geçerli TOTP ister; eski 10 kodun hepsi geçersiz olur, yeni 10 kod bir kez gösterilir.
- **2FA'yı yeniden kur (yeni telefon):** şifre + e-posta kodu ister (A.3-A.6 tekrarı); eski sır yeni sır etkinleşince silinir; kullanıcının diğer bütün web oturumları iptal edilir.
- **Tüm oturumlardan çık:** mevcut `logout-all`.

### D. Kayıp cihaz + kurtarma kodları da yok
Self-servis yol **yok** (kasıtlı: e-posta tek başına 2FA'yı atlatmamalı). Operasyon komutu: kullanıcı Railway kabuğunda `admin:mfa-reset <e-posta>` çalıştırır → AdminMfa kaydı silinir, admin'in bütün web oturumları iptal edilir, güvenlik olayı yazılır. Admin sonraki girişte A akışıyla yeniden kayıt olur. (Kullanıcı sorusu S2.)

### E. Oturum süresi dolması
- 30 dk boyunca "kullanıcı etkinliği" sayılan istek yoksa ya da açılıştan 8 saat geçtiyse sonraki istek 401 `WEB_SESSION_INVALID` alır; panel "oturumunuz sona erdi" bildirimiyle `/panel/admin/giris`'e döner, girişten sonra kaldığı sayfaya döner.
- Yoklama uçları (ör. bekleyen başvuru/şikâyet rozet sayısı, metrik otomatik yenileme varsa) oturumu **uzatmaz** (Faz 1 `NO_TOUCH_REQUESTS` kuralı).
- Bitişe 2 dk kala panel uyarı gösterir ("oturumu uzat" → zararsız bir yazma dışı istek *dokunan* uç). Uyarı opsiyonel değil: kısa oturumda form kaybını önler.

### F. Vergi levhası PDF
1. Web restoran başvurusu (Faz 1 ekranı) JPG/PNG'ye ek olarak **PDF** kabul eder (5 MB, mevcut kural).
2. Backend kayıtta levhanın türünü içerikten (dosya imzası) doğrular: yalnızca JPEG, PNG, PDF; beyan edilen tür ile içerik uyuşmazsa 400.
3. Admin inceleme modalı: resimse `<img>`, PDF ise gömülü görüntüleyici; ikisinde de "yeni sekmede aç" ve "indir". Görüntüleme, belgeyi doğru `Content-Type`'la ve tarayıcıda betik çalıştırmayacak şekilde servis eden ayrı bir admin ucundan yapılır (data URL iframe'i panel CSP'sine takılır ve PDF içi betik riski taşır).
4. Mobil admin PDF'i gösteremez (bugün yalnızca `<Image>`); mobil değişmediği için PDF levhalı başvurular mobilde boş önizleme gösterir → web'den incelenir (§8 risk).

## 4. İş kuralları

1. **2FA kapısı:** Çerezle gelen bütün `/api/admin/*` ve `/api/logs` istekleri (yeni admin giriş/2FA uçları hariç) `requireAdmin` **ve** `mfaVerifiedAt != null` ister. Eksikse 403 `{ code: 'MFA_REQUIRED' }`. Bearer istekleri bu fazda muaf (ADR #21).
2. **`ADMIN_WEB_ONLY`** (varsayılan `false`): `true` iken `/api/admin/*`, `/api/logs`, `/webhooks/google-play/last` Bearer'ı 403 `{ code: 'ADMIN_WEB_ONLY' }` ile reddeder (mobil `/admin/login` dahil). Bu fazda açılmaz.
3. **Oturum süreleri:** admin 30 dk boşta / 8 sa mutlak (env ile ayarlanabilir: `WEB_SESSION_ADMIN_IDLE_MINUTES`, `WEB_SESSION_ADMIN_ABSOLUTE_HOURS`); restoran 72 sa / 14 gün (değişmez). Admin oturumunda `lastSeenAt` yazma aralığı boşta süreyi anlamsızlaştırmamalı (5 dk aralık 30 dk için kabul; sınır testi).
4. **Oturum kimliği yenileme:** şifre adımında, 2FA doğrulamasında, 2FA etkinleştirmede.
5. **TOTP:** RFC 6238, SHA-1, 30 sn, 6 hane, ±1 adım; aynı ya da daha eski adım yeniden kabul edilmez (`lastUsedStep`). Kod girdisinde boşluk temizlenir.
6. **Kurtarma kodları:** 10 adet, tek kullanımlık, yalnızca hash'leri saklanır, büyük/küçük harf ve tire duyarsız karşılaştırılır.
7. **E-posta kodu:** 6 hane, 10 dk, tek kullanım, en çok 5 deneme; gönderim mevcut adres başı saatlik sınıra (`EMAIL_SEND_MAX_PER_HOUR`) tabi. Yalnızca hesabın kayıtlı admin e-postasına gider.
8. **Hata sayaçları:** 2FA adımında oturum başına 5 hata → oturum silinir; ayrıca hesap başına 15 dk'da 10 2FA hatası → mevcut hesap kilidi (`LOGIN_ACCOUNT_LOCKED`) devreye girer (oturum yenileyerek sınırsız deneme engellenir).
9. **`MFA_ENCRYPTION_KEY`:** üretimde zorunlu; yoksa ya da 32 bayta çözülemiyorsa uygulama açılmaz (fail-closed, `validateWebEnv`). Geliştirme/testte yoksa 2FA uçları 503 döner (sessizce şifresiz saklama yok).
10. **Rol:** web oturumu `RESTAURANT` ve `ADMIN` rollerine açılır; restoran giriş ucu admin'i, admin giriş ucu restoranı **aynı genel mesajla** reddeder (hesap rolü sızdırılmaz).
11. **Şifre sıfırlama:** ADMIN rolünün sıfırlama bağlantısı `/panel/sifre-sifirla?token=` olur (bugün eski uygulama bağlantısı). Başarılı sıfırlama admin'in bütün web oturumlarını iptal eder (mevcut kural). Sıfırlama 2FA'yı **sıfırlamaz**.
12. **Askıya alma:** admin başka bir admin'i askıya alabilir (mevcut kod engellemiyor); kendini alamaz (mevcut). Son etkin admin'i askıya almak engellenir (yeni kural, öneri — §11 varsayım V4).
13. **Yıkıcı işlemler** (sezon sıfırlama, bildirim temizliği, yorum silme, askı, red) web'de onay modalı ister; sezon sıfırlama ek olarak işlem adının yazılmasını ister.

## 5. Denetim kaydı kapsamı

İki katman (ikisi de zaten var, Faz 2 tutarlı hale getirir):
- **`logSecurityEvent(EVENTS.ADMIN_ACTION, …)`** → stdout JSON + Sentry. Alanlar: `adminId`, `action` (sabit kod: `RESTAURANT_APPROVE`, `RESTAURANT_REJECT`, `TAX_CERTIFICATE_VIEW`, `USER_SUSPEND`, `USER_UNSUSPEND`, `REVIEW_DELETE`, `REPORT_HANDLE`, `JOB_RUN`, `PLACE_REQUEST_REVIEW`), `targetType`, `targetId`, `authMethod` (`bearer` | `cookie`), `requestId`, `ip`, `result` (`ok` | `error`). Şifre, token, levha içeriği, red nedeni metni, yorum metni **yazılmaz**.
- **`UserLog` (`logRequest`)** → admin Loglar ekranında görünen kalıcı iz. Bugün eksik olanlar eklenir: yorum silme, şikâyet işlemi, job tetikleme, levha görüntüleme.
- **2FA olayları** (`logSecurityEvent`): `ADMIN_WEB_LOGIN` (başarılı şifre adımı), `ADMIN_MFA_VERIFIED`, `ADMIN_MFA_FAILED`, `ADMIN_MFA_RECOVERY_USED` (kalan kod sayısıyla), `ADMIN_MFA_ENROLLED`, `ADMIN_MFA_RECOVERY_REGENERATED`, `ADMIN_MFA_RESET` (operasyon komutu), `ADMIN_BEARER_REJECTED` (`ADMIN_WEB_ONLY`).
- Mobil (Bearer) admin işlemleri de aynı kaydı üretir (`authMethod: 'bearer'`) — kayıt uca bağlıdır, istemciye değil.
- Kayıt "best-effort"tur: yazılamaması işlemi düşürmez (mevcut idiyom), ama `logSecurityEvent` stdout'a her durumda yazar.

## 6. `/admin/seed` kararı (öneri)

Bugün: `ADMIN_SEED_SECRET` tanımlıysa, hiç admin yokken başlıksız internetten admin oluşturur; DB'de admin varsa 409. Mobil ekran kullanmıyor.
**Öneri: uç tamamen kaldırılsın** (404). Yerine depoda bir operasyon komutu: `admin:create <e-posta> <görünen ad>` — şifreyi etkileşimli sorar (komut satırı geçmişine düşmez), yalnızca sunucu kabuğundan (Railway) çalışır, güvenlik olayı yazar. Gerekçe: internete açık, kimlik doğrulamasız, ortam değişkeniyle açılabilen bir "admin yarat" ucu web admin yüzeyi açıldıktan sonra gereksiz risk; ilk admin zaten var (doğrulanmadı — S1).
Bedeli: `tests/integration/admin.test.js`'teki seed testleri ve `adminService.seedAdmin` birim testleri **silinir/uyarlanır** (S22-1 "testler değişmeden yeşil" kuralına bilinçli istisna; issue'da yazılı). Mobil `services/admin.ts` `seedAdmin` fonksiyonu Faz 4'te mobil admin ile birlikte gider.
Kullanıcı kaldırmayı istemezse geri dönüş: uç kalır, varsayılan kapalı (env yoksa 503, bugünkü davranış), ayrıca üretimde `ADMIN_SEED_SECRET` tanımlıysa açılışta uyarı loglanır.

## 7. Veri alanları

- **AdminMfa** (ADR §5): kullanıcı (tekil), şifreli sır, etkinleşme zamanı, son kullanılan adım, kurtarma kodu hash'leri, kalan kod sayısı türetilebilir. `User` tablosuna kolon eklenmez (S21-1).
- **Kayıt e-posta kodu:** kısa ömürlü, hash'li, deneme sayaçlı (yeri backend kararı).
- **Vergi levhası:** içerik + içerikten doğrulanmış tür (`image/jpeg`, `image/png`, `application/pdf`); admin detay yanıtında `hasTaxCertificate` + `taxCertificateType`.
- **Admin abonelik listesi satırı:** restoran adı, sahibi e-postası, sağlayıcı (bugün `storeTransactionId` doluysa Play, değilse iç/trial), durum, bitiş tarihi. Faz 3: iyzico durumu, sonraki çekim, tolerans bitişi.

## 8. Hata ve uç durumlar

| Durum | Beklenen |
|---|---|
| Admin şifreyi doğru, 2FA'yı girmeden admin ucunu çağırır | 403 `MFA_REQUIRED`; panel 2FA ekranına döner. |
| Restoran çerezi `/api/admin/*` | 403 (mevcut `requireAdmin` mesajı). |
| Admin `POST /api/auth/web/login` (restoran ucu) | Yanlış şifreyle aynı genel ret. |
| Restoran/USER `POST /api/admin/login/web` | Yanlış şifreyle aynı genel ret. |
| Aynı TOTP kodu 30 sn içinde ikinci kez | Ret (tekrar saldırısı). |
| Saat kayması > 30 sn | Ret; ekranda "telefonunuzun saatinin otomatik ayarlı olduğundan emin olun" yardımı. |
| Aynı kurtarma kodu ikinci kez | Ret. |
| `enroll/confirm` ikinci kez çağrılır (URI'yi yeniden almak için) | Yeni sır üretmez, URI'yi yeniden vermez; akış `enroll/start`'tan yeniden başlar. |
| Etkin 2FA'sı olan admin `enroll/*` çağırır (oturum içi yeniden kurulum dışında) | 409; mevcut sır değişmez. |
| E-posta kodu süresi dolmuş / 5 hatalı deneme | 400; yeni kod istenir. |
| Resend erişilemez | `enroll/start` 503 "kod gönderilemedi"; oturum açık kalır. |
| `MFA_ENCRYPTION_KEY` değişti (sır çözülemiyor) | 2FA doğrulama 500 değil, güvenlik olayı + "2FA doğrulanamadı, yöneticiyle iletişime geçin"; kurtarma kodları çalışmaya devam eder; çözüm §3-D. |
| Oturum 2FA ekranındayken 30 dk boşta | 401; baştan giriş. |
| Admin iki sekmede; birinde çıkış | Diğer sekmenin sonraki isteği 401 → giriş ekranı. |
| Vergi levhası bozuk/boş PDF | Görüntüleyici hata gösterir, "indir" çalışır; onay/red engellenmez. |
| 5 MB üstü ya da türü uymayan levha (ör. `.pdf` uzantılı EXE) | Başvuruda 400, Türkçe mesaj. |
| Eski (Faz 1) levhalar türsüz kayıtlı | İçerikten tür tespit edilir; tespit edilemezse "görüntülenemiyor, indir". |
| Askıya alınacak kullanıcı zaten askıda / etkin | İşlem idempotent; liste güncellenir. |
| Şikâyet zaten çözülmüş | Tekrar işlenebilir (mevcut davranış); web uyarı gösterir. |
| Job çalışırken hata | 500 + `detail`; web hata toast'u, denetim kaydı `result:'error'`. |
| Job iki kez hızlı tıklanır | Buton istek sürerken kilitli; sunucu tarafında kilit yok (mevcut kasıtlı davranış). |
| Metrik ucu farklı replikadan döner | Ekran notu; değerler sıçrayabilir. |
| Abonelik listesi boş | Boş durum: "Henüz abonelik yok. Ödeme entegrasyonu (Faz 3) sonrası burada görünecek." |
| `ADMIN_WEB_ONLY=true` iken mobil admin | 403; mobil mevcut genel hata gösterir (Faz 4 konusu). |

## 9. Kapsam dışı (Faz 2)

- Mobil admin kaldırma ve `ADMIN_WEB_ONLY`'nin açılması (Faz 4).
- Abonelik listesinde iyzico alanları, iade/iptal işlemleri (Faz 3/5).
- Yorumlarda bayrak/şikâyet sistemi, sunucu tarafı kullanıcı durum filtresi, log "seviye"/"istek kimliği" alanları — yeni özellik sayılır (iş emri: yalnızca mevcut işlevler taşınır).
- Birden çok admin rolü/yetki seviyesi, admin davet akışı.
- WebAuthn/passkey, SMS OTP.
- `MFA_ENCRYPTION_KEY` rotasyonu.
- Mobil JWT iptali (ADR §8).
- Denetim kaydı saklama/silme politikası (S3 cevabına göre ayrı iş).

## 10. Web E2E yolculuğu (zorunlu)

Tohumlanmış admin (2FA'sız) → şifre → e-posta kodu (yakalanan e-postadan) → TOTP (test, sırdan kodu üretir) → kurtarma kodları ekranı → bekleyen başvuruyu (PDF levhalı) inceler ve onaylar → restoran onaylı olur → kullanıcı askıya alır → çıkış → yeniden giriş kurtarma koduyla → 2FA'sız admin ucuna erişim 403. Ayrı senaryo: oturum boşta süresi (zaman enjeksiyonu ya da kısa env).

## 11. Varsayımlar (ekip kararı; raporda belirtildi)

- **V1:** Admin bölümü aynı SPA'da, `/panel/admin/*`; giriş `/panel/admin/giris`. Restoran giriş sayfasında admin bağlantısı yok.
- **V2:** Moderasyon (yorum, şikâyet), yer talepleri, abonelikler ve 2FA kayıt/kurtarma ekranlarının tasarımı yok; `BILESENLER.md` bileşenleri (tablo, sekme, modal, OtpInput, boş durum) ile kurulur, ayrı tasarım turu açılmaz. İstenirse → `ui-tasarimci`.
- **V3:** QR kodu tarayıcıda yerel olarak çizilir; sır veya URI hiçbir dış servise gönderilmez.
- **V4:** Son etkin admin askıya alınamaz (yeni küçük kural; kilitlenmeyi önler).
- **V5:** Mobil admin PDF levhayı göstermez; mobil değişmez, PDF'ler web'den incelenir.
- **V6:** Denetim kaydı için yeni tablo açılmaz; `UserLog` + `logSecurityEvent` yeterli.
- **V7:** `ADMIN_WEB_ONLY` kodu Faz 2'de yazılır, kapalı gelir.

## 12. Kullanıcıya Sorular

- **S1 — Admin hesapları:** Canlıda kaç admin hesabı var, e-posta adresleri gerçek ve erişilebilir mi? (2FA kayıt kodu oraya gidecek.) *Varsayım: tek admin, e-postası erişilebilir.*
- **S2 — 2FA kurtarma politikası:** Telefon + kurtarma kodları birlikte kaybolursa sıfırlamayı yalnızca sunucu kabuğundan (Railway, sen) çalıştırılan bir komutla yapmak kabul mü? İkinci bir admin hesabı açıp birbirinin 2FA'sını sıfırlayabilmesini ister misin? *Varsayım: yalnızca komut; ikinci admin yok.*
- **S3 — `/admin/seed`:** Uç tamamen kaldırılsın mı (yerine sunucu komutu)? *Varsayım: kaldırılır (§6).*
- **S4 — Mobil admin'in 2FA'sız yolu:** Faz 2 canlıya çıkınca mobil admin Faz 4'e kadar 2FA'sız çalışmaya devam edecek (iş emri bu). Web admin hazır olur olmaz `ADMIN_WEB_ONLY` açılıp mobil admin hemen kapatılsın mı? *Varsayım: iş emrindeki gibi Faz 4'te.*
- **S5 — Denetim kaydı saklama süresi:** `UserLog` bugün süresiz tutuluyor. KVKK açısından bir süre (ör. 2 yıl) belirlemek ister misin? *Varsayım: bu fazda değişiklik yok.*

## 13. Backlog (GitHub, etiket `faz2-web` + `backlog` + alan)

Numaralar ve sıra rapor ve issue'larda; bağımlılıklar her issue'nun "Bağımlılıklar" başlığında.

| # | Başlık (kısa) | Alan | Bağımlılık |
|---|---|---|---|
| #546 | Backend: admin TOTP 2FA çekirdeği, şifreli sır, kurtarma kodları, `MFA_ENCRYPTION_KEY`, `admin:mfa-reset` | backend, veritabani | — |
| #547 | Backend: admin web oturumu (30 dk/8 sa), 2FA kapısı, `ADMIN_WEB_ONLY`, ADMIN sıfırlama bağlantısı | backend | — |
| #548 | Backend: admin web girişi ve 2FA uçları (şifre, TOTP/kurtarma, e-posta kodlu kayıt, yenileme) | backend | #546, #547 |
| #549 | Backend: denetim kaydı (`ADMIN_ACTION`), `/admin/seed` kararı + `admin:create`, abonelik listesi iskeleti, son-admin kuralı | backend | — |
| #550 | Backend: vergi levhası PDF kabulü, içerik doğrulaması, admin için güvenli belge ucu | backend | — |
| #551 | Web: admin iskeleti, giriş ve 2FA ekranları, hesap güvenliği, oturum süresi uyarısı | frontend | #547, #548 |
| #552 | Web: metrikler, istatistik, analitik, job tetikleme, loglar (CSV) | frontend | #551 |
| #553 | Web: restoran onayları + levha görüntüleme (JPG/PNG/PDF), başvuru formunda PDF | frontend | #551, #550 |
| #554 | Web: kullanıcılar (askı) + şikâyet moderasyonu | frontend | #551 |
| #555 | Web: yorum moderasyonu, yer talepleri, abonelik görünümü | frontend | #551, #549 |
| #556 | Test: admin web E2E (2FA kaydı→onay→askı, kurtarma kodu, 2FA kapısı, boşta kalma) | frontend, testing | #548, #550, #551, #553, #554 |

Sıra: **Dalga 1 (paralel):** #546 ∥ #547 ∥ #549 ∥ #550 (backend). **Dalga 2:** #548 (backend). **Dalga 3:** #551 (web). **Dalga 4 (paralel):** #552 ∥ #553 ∥ #554 ∥ #555. **Dalga 5:** #556.
Frontend, Dalga 1-2 sürerken #551'i sözleşmeye (ADR §3 + bu belge) göre sahte API ile başlatabilir; birleştirme #548 sonrası.
