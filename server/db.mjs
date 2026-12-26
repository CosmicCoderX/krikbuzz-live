import {readFileSync,mkdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
const schema=readFileSync(new URL("./schema.sql",import.meta.url),"utf8");
export async function openDatabase(url=process.env.DATABASE_URL){
 if(url){const {Pool}=await import("pg");const pool=new Pool({connectionString:url,max:10});await pool.query(schema);await pool.query("ALTER TABLE chat_attempts ALTER COLUMN timestamp TYPE BIGINT USING timestamp::BIGINT");
 const adapt=c=>({all:async(q,...p)=>(await c.query(q.replace(/\?/g,()=>"$"+(++idx)),p)).rows,run:async(q,...p)=>{let n=0;return c.query(q.replace(/\?/g,()=>"$"+(++n)),p)}}); // use scoped placeholder indices
 function conn(c){return {all:async(q,...p)=>{let n=0;return (await c.query(q.replace(/\?/g,()=>"$"+(++n)),p)).rows},run:async(q,...p)=>{let n=0;return c.query(q.replace(/\?/g,()=>"$"+(++n)),p)}}}
 return {kind:"postgres",read:async(fn)=>{const c=await pool.connect();try{return await fn(conn(c))}finally{c.release()}},tx:async(fn)=>{const c=await pool.connect();try{await c.query("BEGIN");await c.query("SELECT pg_advisory_xact_lock(476128)");const result=await fn(conn(c));await c.query("COMMIT");return result}catch(e){await c.query("ROLLBACK");throw e}finally{c.release()}},close:()=>pool.end()};
 }
 if(process.env.NODE_ENV==="production")throw Error("DATABASE_URL required in production");
 mkdirSync("data",{recursive:true});const db=new DatabaseSync(process.env.SQLITE_PATH||"data/krikbuzz.sqlite");db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;"+schema);
 const c={all:async(q,...p)=>db.prepare(q).all(...p),run:async(q,...p)=>db.prepare(q).run(...p)};
 let tail=Promise.resolve();function serial(fn){const p=tail.then(fn);tail=p.catch(()=>{});return p}
 return {kind:"sqlite",read:fn=>serial(()=>fn(c)),tx:fn=>serial(async()=>{db.exec("BEGIN IMMEDIATE");try{const r=await fn(c);db.exec("COMMIT");return r}catch(e){db.exec("ROLLBACK");throw e}}),close:async()=>{await tail;db.close()}};
}
export const parse = v=>JSON.parse(v);
export const one=async(c,q,...p)=>(await c.all(q,...p))[0];

