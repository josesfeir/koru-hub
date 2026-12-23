-- AlterEnum
ALTER TYPE "PaymentProvider" ADD VALUE 'WHOP';

-- AlterTable
ALTER TABLE "PaymentConfig" ADD COLUMN "sandbox" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN "providerProductId" TEXT;
