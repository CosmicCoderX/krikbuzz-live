import {createHash} from "node:crypto";
import {one,parse} from "./db.mjs";
const MAGIC="258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
function frame(op,payload){const d=Buffer.isBuffer(payload)?payload:Buffer.from(payload);let h;if(d.length<126){h=Buffer.from([0x80|op,d.length])}else if(d.length<65536){h=Buffer.alloc(4);h[0]=0x80|op;h[1]=126;h.writeUInt16BE(d.length,2)}else{h=Buffer.alloc(10);h[0]=0x80|op;h[1]=127;h.writeBigUInt64BE(BigInt(d.length),2)}return Buffer.concat([h,d])}
export function hub(server,db,originAllowed){
 const clients=new Set();let closed=false;
 function send(c,obj){if(c.socket.destroyed||c.socket.writableLength>1024*1024){c.socket.destroy();return false}return c.socket.write(frame(1,JSON.stringify(obj))),true}
 function ball(c,b){if(b.seq<=c.last)return;if(c.replaying){c.buffer.set(b.seq,b);if(c.buffer.size>10000)c.socket.destroy();return}if(b.seq!==c.last+1){c.socket.destroy();return}if(send(c,b))c.last=b.seq}
 function publish(e){for(const c of clients){if(e.type!=="matches_update"&&String(e.matchId||"demo")!==c.matchId)continue;if(e.type==="ball")ball(c,e);else if(!c.replaying)send(c,e)}}
 async function replay(c,since){try{const boundary=c.matchId==="demo"?await db.read(async d=>(await one(d,"SELECT seq FROM match_state WHERE id=?","demo")).seq):0;if(since>boundary){c.socket.destroy();return}let cursor=since;while(cursor<boundary&&!c.socket.destroyed){const rows=await db.read(d=>d.all("SELECT data FROM balls WHERE match_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT 512",c.matchId,cursor,boundary));if(!rows.length)throw Error("Missing replay records");for(const r of rows){const b=parse(r.data);if(b.seq!==cursor+1)throw Error("Replay gap");if(!send(c,b))return;cursor=b.seq;c.last=cursor}if(c.socket.writableLength>128*1024)await new Promise(r=>setTimeout(r,20))}
 if(c.socket.destroyed)return;c.replaying=false;for(const b of [...c.buffer.values()].sort((a,b)=>a.seq-b.seq))ball(c,b);c.buffer.clear();send(c,{type:"ready",seq:c.last,matchId:c.matchId});
 }catch{c.socket.destroy()}}
 server.on("upgrade",(req,socket,head)=>{try{const url=new URL(req.url,"http://localhost");const key=req.headers["sec-websocket-key"];const matchId=url.searchParams.get("matchId")||"",raw=url.searchParams.get("since")??"0",since=Number(raw);if(url.pathname!=="/ws"||!(/^[A-Za-z0-9_-]{1,200}$/.test(matchId))||!/^\d+$/.test(raw)||!Number.isSafeInteger(since)||!key||req.headers["sec-websocket-version"]!=="13"||!originAllowed(req)){socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");return}
 socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+createHash("sha1").update(key+MAGIC).digest("base64")+"\r\n\r\n");
 const c={socket,matchId,last:since,replaying:true,buffer:new Map(),alive:true,input:Buffer.alloc(0)};clients.add(c);socket.setNoDelay(true);socket.on("error",()=>clients.delete(c));socket.on("close",()=>clients.delete(c));
 function receive(d){c.input=Buffer.concat([c.input,d]);if(c.input.length>65536){socket.destroy();return}while(c.input.length>=2){const x=c.input,op=x[0]&15,masked=x[1]&128;let len=x[1]&127,off=2;if(!masked||!(x[0]&128)){socket.destroy();return}if(len===126){if(x.length<4)return;len=x.readUInt16BE(2);off=4}else if(len===127){socket.destroy();return}if(len>8192){socket.destroy();return}if(x.length<off+4+len)return;const mask=x.subarray(off,off+4),data=Buffer.from(x.subarray(off+4,off+4+len));for(let n=0;n<len;n++)data[n]^=mask[n%4];c.input=x.subarray(off+4+len);if(op===8){socket.end(frame(8,Buffer.alloc(0)));return}if(op===9)socket.write(frame(10,data));if(op===10)c.alive=true;if(![8,9,10].includes(op)){socket.destroy();return}}}
 socket.on("data",receive);if(head.length)receive(head);void replay(c,since)
 }catch{socket.destroy()}});
 const timer=setInterval(()=>{for(const c of clients){if(!c.alive){c.socket.destroy();continue}c.alive=false;c.socket.write(frame(9,Buffer.from("ping")))}},20000);timer.unref();
 return {publish,count:()=>clients.size,close:()=>{closed=true;clearInterval(timer);for(const c of clients)c.socket.destroy();clients.clear()}};
}

