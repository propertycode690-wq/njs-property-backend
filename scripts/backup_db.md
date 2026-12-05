# Database Backup Before Migrations

Always take a full MySQL backup before running `prisma migrate deploy` or any schema/data script.

## 1. Local / Self-Hosted MySQL Backup
Replace `<DB_HOST>`, `<DB_PORT>`, `<DB_USER>`, and `<DB_NAME>` with values from `backend/.env` (`DATABASE_URL`). Do not commit `.sql` backups or credentials to git.

```bash
mysqldump -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p --single-transaction --routines --triggers <DB_NAME> > backup_$(date +%Y%m%d_%H%M%S).sql
```

### Windows PowerShell
```powershell
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
mysqldump -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p --single-transaction --routines --triggers <DB_NAME> > "backup_$ts.sql"
```

## 2. Verify Backup File
Confirm the generated `.sql` file is non-empty before proceeding:
```powershell
Get-Item backup_*.sql | Select-Object Name, Length
```

## 3. Restore (Only If Needed)
```bash
mysql -h <DB_HOST> -P <DB_PORT> -u <DB_USER> -p <DB_NAME> < backup_YYYYMMDD_HHMMSS.sql
```
