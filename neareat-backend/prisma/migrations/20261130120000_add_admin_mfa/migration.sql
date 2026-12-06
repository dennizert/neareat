-- Admin web paneli 2FA (issue #546, #547; ADR-001 #9, §5).
-- Yalnızca EKLEME — mevcut veriye dokunmuyor, geriye uyumlu (yeni kolonlar NULL ya da varsayılanlı).
-- Idempotent: IF NOT EXISTS + koşullu FK, böylece `npm start` (prisma/deploy.js) yarıda kalmış bir
-- uygulamayı tekrar çalıştırsa da kırılmaz.

-- WebSession: açılışta sabitlenen rol (rolü sonradan değişen hesabın oturumu geçersiz) ve
-- oturum başına hatalı 2FA sayacı. Mevcut (Faz 1) satırlarda role = NULL → RESTAURANT sayılır.
ALTER TABLE "web_sessions" ADD COLUMN IF NOT EXISTS "mfa_failed_attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "web_sessions" ADD COLUMN IF NOT EXISTS "role" "UserRole";

CREATE TABLE IF NOT EXISTS "admin_mfa" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "secret_enc" TEXT,
    "pending_secret_enc" TEXT,
    "enroll_purpose" TEXT,
    "enabled_at" TIMESTAMP(3),
    "last_used_step" INTEGER,
    "recovery_code_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "email_code_hash" TEXT,
    "email_code_expires_at" TIMESTAMP(3),
    "email_code_attempts" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_mfa_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "admin_mfa_user_id_key" ON "admin_mfa"("user_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admin_mfa_user_id_fkey'
  ) THEN
    ALTER TABLE "admin_mfa"
      ADD CONSTRAINT "admin_mfa_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
