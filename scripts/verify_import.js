import 'dotenv/config';
import { pathToFileURL } from 'url';
import { verifySurveyBookerImport } from '../src/services/importVerificationService.js';

export { verifySurveyBookerImport };

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fileArg = process.argv[2];
  verifySurveyBookerImport({ csvPath: fileArg, writeReports: true })
    .then((res) => {
      console.log(
        '[Verify Import]',
        JSON.stringify(
          {
            passed: res.passed,
            exportRows: res.exportRows,
            dbCounts: res.dbCounts,
            missingCount: res.missingIds.length,
            duplicateDbCount: res.duplicateDbIds.length,
            mismatchCount: res.fieldMismatches.length,
            monthlyFees: res.monthlyFees,
          },
          null,
          2
        )
      );
      process.exit(res.passed ? 0 : 1);
    })
    .catch((err) => {
      console.error('[Verify Import Error]', err.message);
      process.exit(1);
    });
}
