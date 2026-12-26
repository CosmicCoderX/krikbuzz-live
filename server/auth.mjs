import {randomBytes,randomUUID,scrypt as cb,timingSafeEqual,createHmac} from "node:crypto";
import {promisify} from "node:util";
const scrypt=promisify(cb);
let argon;try{argon=await import("argon2")}catch{if(process.env.NODE_ENV==="production")throw Error("argon2 dependency required in production")}
const secret=process.env.JWT_SECRET||randomBytes(48).toString("hex");
if(process.env.NODE_ENV==="production"&&(!process.env.JWT_SECRET||secret.length<32))throw Error("Strong JWT_SECRET required");
export async function hash(password){if(argon)return argon.hash(password,{type:argon.argon2id});const salt=randomBytes(16).toString("hex");return "scrypt:"+salt+":"+(await scrypt(password,salt,64)).toString("hex")}
export async function verify(password,encoded){if(encoded.startsWith("$argon2"))return !!argon&&argon.verify(encoded,password);const [,salt,key]=encoded.split(":");if(!salt||!key)return false;const a=Buffer.from(key,"hex"),b=await scrypt(password,salt,64);return a.length===b.length&&timingSafeEqual(a,b)}
const enc=o=>Buffer.from(JSON.stringify(o)).toString("base64url");const sig=s=>createHmac("sha256",secret).update(s).digest("base64url");
export const safe=u=>({id:u.id,name:u.name,email:u.email,role:u.role});
export function token(u){const expiry=process.env.JWT_EXPIRES_IN||"24h",m=expiry.match(/^(\d+)([smhd])$/);const ttl=m?Number(m[1])*({s:1,m:60,h:3600,d:86400})[m[2]]:86400;const a=enc({alg:"HS256",typ:"JWT"})+"."+enc({sub:u.id,exp:Math.floor(Date.now()/1000)+ttl});return a+"."+sig(a)}
export function identity(header){try{const [a,b,c]=header?.replace(/^Bearer /,"").split(".")||[];const expected=Buffer.from(sig(a+"."+b)),actual=Buffer.from(c);if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return null;const p=JSON.parse(Buffer.from(b,"base64url"));return p.exp>Date.now()/1000?p.sub:null}catch{return null}}
export const newUser=(name,email,password,role="fan")=>({id:randomUUID(),name,email,password,role,created:new Date().toISOString()});

