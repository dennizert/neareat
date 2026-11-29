'use strict';

// Timing-safe giriş için sahte bcrypt hash'i. Kullanıcı bulunamadığında (ya da şifresi
// yokken) da bcrypt.compare çalıştırılır → yanıt süresinden hesabın varlığı anlaşılamaz.
//
// Kaynak koda sabit bir hash YAZILMAZ: süreç açılırken rastgele bir değerden bir kez
// üretilir (gizli tarama araçları sabit bcrypt hash'ini sızıntı sanıyordu; tek kaynak da
// authController ile webAuthService arasındaki kopyayı kaldırır). Maliyet faktörü gerçek
// kullanıcı hash'leriyle (10) aynı olmalı, yoksa süre farkı yine hesabın varlığını ele verir.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);

module.exports = { DUMMY_HASH };
