-- Admin switch for the checkout coupon field (off by default)
ALTER TABLE "site_settings" ADD COLUMN IF NOT EXISTS "coupon_enabled" BOOLEAN NOT NULL DEFAULT false;
