import { pg,inTransaction } from '../lib/postgres';
import { docs,toDoc,mongo } from '../lib/mongo';
import { type Data } from '../lib/model';
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
let running=true;process.on('SIGTERM',()=>{running=false});process.on('SIGINT',()=>{running=false});
async function processOne(){
  return inTransaction(async c=>{
    const r=await c.query(`SELECT e.* FROM replication_events e WHERE e.status <> 'completed' AND e.next_attempt_at<=now() AND NOT EXISTS (SELECT 1 FROM replication_events older WHERE older.transaction_id=e.transaction_id AND older.version<e.version AND older.status<>'completed') ORDER BY e.id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    const e=r.rows[0];if(!e)return false;
    try {
      const current=await docs.findOne({_id:e.transaction_id});
      if(current && current.placement!=='both')throw Error('Target placement mismatch');
      if(!current || current.version<e.version){
        const next=toDoc(e.payload as Data,'both',e.version);
        if(!current)await docs.insertOne(next);
        else {const applied=await docs.replaceOne({_id:e.transaction_id,placement:'both',version:current.version},next);if(!applied.matchedCount)throw Error('Concurrent replica change; retry');}
      }
      await c.query("UPDATE replication_events SET status='completed',attempts=attempts+1,completed_at=now(),last_error=NULL WHERE id=$1",[e.id]);
      console.log(`Replicated event ${e.id}: ${e.transaction_id} v${e.version}`);
    } catch(error) {
      const delay=Math.min(30,2**Math.min(e.attempts+1,5));
      await c.query("UPDATE replication_events SET status='retrying',attempts=attempts+1,last_error=$2,next_attempt_at=now()+($3::int*interval '1 second') WHERE id=$1",[e.id,String(error).slice(0,2000),delay]);
      console.error(`Event ${e.id} retry in ${delay}s:`,String(error));
    }
    return true;
  });
}
async function main(){
  console.log('Replication worker: PostgreSQL → MongoDB');
  let heartbeat=0;
  while(running){
    try {if(Date.now()-heartbeat>2000){await pg.query('INSERT INTO worker_status(id,heartbeat) VALUES(1,now()) ON CONFLICT(id) DO UPDATE SET heartbeat=now()');heartbeat=Date.now();}if(!await processOne())await wait(750);}
    catch(e){console.error('Worker:',String(e));await wait(2000);}
  }
  await Promise.allSettled([pg.end(),mongo.close()]);
}
main().catch(e=>{console.error(e);process.exit(1)});
