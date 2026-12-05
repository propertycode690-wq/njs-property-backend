-- AlterTable: ComplaintLog category
ALTER TABLE `complaint_logs`
    ADD COLUMN `category` VARCHAR(191) NOT NULL DEFAULT 'GENERAL';
