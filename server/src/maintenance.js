import { pool,transaction } from './db.js';
import {createDataRetention} from './dataRetention.js';
import { integrityReport } from './integrity.js';
try {
  // Idempotency and financial records are deliberately retained.
  const retention=await createDataRetention({transaction})();
  const report = await integrityReport({force:false});
  console.log(JSON.stringify({retention,...report}));
  if (!report.ok) process.exitCode = 1;
} finally { await pool.end(); }
