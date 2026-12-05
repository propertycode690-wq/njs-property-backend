-- Additive migration for P15: Conversations, per-message conversation links, attachments & safe backfill

CREATE TABLE `conversations` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `legacyKey` VARCHAR(191) NULL,
    `customerId` INTEGER NOT NULL,
    `jobId` INTEGER NULL,
    `subject` VARCHAR(191) NOT NULL DEFAULT 'General Enquiry',
    `assignedToId` INTEGER NULL,
    `status` ENUM('OPEN', 'AWAITING_ADMIN', 'AWAITING_CUSTOMER', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `lastMessageAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastReminderAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `conversations_legacyKey_key`(`legacyKey`),
    INDEX `conversations_customerId_idx`(`customerId`),
    INDEX `conversations_jobId_idx`(`jobId`),
    INDEX `conversations_assignedToId_idx`(`assignedToId`),
    INDEX `conversations_status_idx`(`status`),
    INDEX `conversations_lastMessageAt_idx`(`lastMessageAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `messages`
    ADD COLUMN `conversationRefId` INTEGER NULL,
    ADD COLUMN `attachmentDocumentId` INTEGER NULL;

CREATE INDEX `messages_conversationRefId_idx` ON `messages`(`conversationRefId`);
CREATE INDEX `messages_attachmentDocumentId_idx` ON `messages`(`attachmentDocumentId`);

ALTER TABLE `conversations`
    ADD CONSTRAINT `conversations_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT `conversations_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT `conversations_assignedToId_fkey` FOREIGN KEY (`assignedToId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `messages`
    ADD CONSTRAINT `messages_conversationRefId_fkey` FOREIGN KEY (`conversationRefId`) REFERENCES `conversations`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT `messages_attachmentDocumentId_fkey` FOREIGN KEY (`attachmentDocumentId`) REFERENCES `documents`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Safe backfill: create Conversation rows for existing conv-user-<id> messages where the user exists
INSERT IGNORE INTO `conversations` (`legacyKey`, `customerId`, `jobId`, `subject`, `status`, `lastMessageAt`, `createdAt`, `updatedAt`)
SELECT
    m.`conversationId` AS `legacyKey`,
    u.`id` AS `customerId`,
    MAX(m.`jobId`) AS `jobId`,
    'Portal Messages' AS `subject`,
    'OPEN' AS `status`,
    MAX(m.`createdAt`) AS `lastMessageAt`,
    MIN(m.`createdAt`) AS `createdAt`,
    NOW(3) AS `updatedAt`
FROM `messages` m
INNER JOIN `users` u
    ON m.`conversationId` = CONCAT('conv-user-', u.`id`)
GROUP BY m.`conversationId`, u.`id`;

-- Link existing messages to their backfilled Conversation row
UPDATE `messages` m
INNER JOIN `conversations` c
    ON c.`legacyKey` = m.`conversationId`
SET m.`conversationRefId` = c.`id`
WHERE m.`conversationRefId` IS NULL;
