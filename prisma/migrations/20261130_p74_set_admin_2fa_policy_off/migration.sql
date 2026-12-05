INSERT INTO `system_settings` (`key`, `value`, `category`, `updatedAt`)
VALUES ('admin_2fa_policy', 'OFF', 'SECURITY', NOW())
ON DUPLICATE KEY UPDATE `value` = 'OFF', `category` = 'SECURITY', `updatedAt` = NOW();
