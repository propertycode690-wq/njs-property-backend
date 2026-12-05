-- AlterTable: Quote soft delete
ALTER TABLE `quotes`
    ADD COLUMN `deletedAt` DATETIME(3) NULL,
    ADD COLUMN `deletedById` INTEGER NULL;

CREATE INDEX `quotes_deletedAt_idx` ON `quotes`(`deletedAt`);

ALTER TABLE `quotes` ADD CONSTRAINT `quotes_deletedById_fkey` FOREIGN KEY (`deletedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
