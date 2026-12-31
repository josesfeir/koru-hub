-- Toda la plataforma pasa a dólares.
ALTER TABLE "Community" ALTER COLUMN "currency" SET DEFAULT 'USD';
UPDATE "Community" SET "currency" = 'USD';
UPDATE "PaymentConfig" SET "currency" = 'USD';

-- Un precio en moneda local no equivale al mismo número en dólares: el dueño escribe el nuevo.
UPDATE "Plan" SET "active" = false WHERE "currency" <> 'USD';
