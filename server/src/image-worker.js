import { pool } from './db.js';
import { backfillImageVariants } from './imageMaintenance.js';
import { cleanupUnusedImages } from './imageCleanup.js';
import {runImageMaintenance} from './imageRun.js';
try {
  const result=await runImageMaintenance({backfill:backfillImageVariants,cleanup:cleanupUnusedImages});
  console.log(JSON.stringify(result));
  if(result.failed)process.exitCode=1;
} finally { await pool.end(); }
