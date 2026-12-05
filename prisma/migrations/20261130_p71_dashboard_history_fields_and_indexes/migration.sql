-- AlterTable
ALTER TABLE `invoices` ADD COLUMN `requestedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `leads` ADD COLUMN `lsdFee` DECIMAL(12, 2) NULL;

-- AlterTable
ALTER TABLE `quotes` ADD COLUMN `sentAt` DATETIME(3) NULL,
    ADD COLUMN `sentById` INTEGER NULL;

-- AlterTable
ALTER TABLE `terms` ADD COLUMN `sentAt` DATETIME(3) NULL;

-- CreateIndex
CREATE INDEX `email_logs_sentAt_idx` ON `email_logs`(`sentAt`);

-- CreateIndex
CREATE INDEX `email_logs_templateKey_sentAt_idx` ON `email_logs`(`templateKey`, `sentAt`);

-- CreateIndex
CREATE INDEX `invoices_status_createdAt_idx` ON `invoices`(`status`, `createdAt`);

-- CreateIndex
CREATE INDEX `invoices_paidAt_idx` ON `invoices`(`paidAt`);

-- CreateIndex
CREATE INDEX `leads_source_createdAt_idx` ON `leads`(`source`, `createdAt`);

-- CreateIndex
CREATE INDEX `leads_status_createdAt_idx` ON `leads`(`status`, `createdAt`);

-- CreateIndex
CREATE INDEX `leads_isHistorical_createdAt_idx` ON `leads`(`isHistorical`, `createdAt`);

-- CreateIndex
CREATE INDEX `quotes_sentAt_idx` ON `quotes`(`sentAt`);

-- CreateIndex
CREATE INDEX `quotes_acceptedAt_idx` ON `quotes`(`acceptedAt`);

-- CreateIndex
CREATE INDEX `quotes_sentById_idx` ON `quotes`(`sentById`);

-- CreateIndex
CREATE INDEX `report_versions_releasedAt_idx` ON `report_versions`(`releasedAt`);

-- CreateIndex
CREATE INDEX `terms_signed_signedAt_idx` ON `terms`(`signed`, `signedAt`);

-- CreateIndex
CREATE INDEX `terms_sentAt_idx` ON `terms`(`sentAt`);

-- AddForeignKey
ALTER TABLE `quotes` ADD CONSTRAINT `quotes_sentById_fkey` FOREIGN KEY (`sentById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
