import { pool } from './db.js';
import { processDueOrders } from './orders.js';
import { runMerchantJobs } from './merchantJobs.js';
try {
 // Give bounded business summaries a turn even during a slow payment backlog.
 try { console.log(JSON.stringify({merchantJobs:await runMerchantJobs()})); }
 catch(error){console.error('Merchant business jobs failed:',error.code||error.name);process.exitCode=1;}
 try { const result=await processDueOrders();console.log(JSON.stringify(result));if(result.failed) process.exitCode=1; }
 catch(error){console.error('Order job selection failed:',error.code||error.name);process.exitCode=1;}
}
finally { await pool.end(); }
