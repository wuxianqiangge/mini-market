import {pool,transaction} from './db.js';
import {createChatRetention} from './chatRetention.js';
import {runBoundedRetention} from './dataRetention.js';
try {console.log(JSON.stringify({chatRetention:await runBoundedRetention({batch:createChatRetention({transaction})})}));}
catch {console.error('Chat retention failed; next scheduled run will retry');process.exitCode=1;}
finally {await pool.end();}
