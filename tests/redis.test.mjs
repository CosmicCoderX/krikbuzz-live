import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {createRedisBus,hub} from "../server/websocket.mjs";

function createFakeRedisBroker(){
 const channels=new Map();
 let closedCount=0,unsubscribedCount=0;
 function makeClient(){
  const subs=new Map();
  const handlers=new Map();
  return {
   on(ev,fn){handlers.set(ev,fn)},
   async connect(){},
   duplicate(){return makeClient()},
   async subscribe(ch,cb){
    if(!channels.has(ch))channels.set(ch,new Set());
    channels.get(ch).add(cb);
    subs.set(ch,cb);
   },
   async unsubscribe(ch){
    const cb=subs.get(ch);
    if(cb){channels.get(ch)?.delete(cb);subs.delete(ch);unsubscribedCount++}
   },
   async publish(ch,payload){
    for(const cb of channels.get(ch)||[])cb(payload);
   },
   async quit(){closedCount++}
  };
 }
 return {factory:()=>makeClient(),stats:()=>({closedCount,unsubscribedCount})};
}

function readNextJson(ws){
 return new Promise((resolve,reject)=>{
  const onMsg=ev=>{ws.removeEventListener("message",onMsg);resolve(JSON.parse(ev.data))};
  const onErr=err=>{ws.removeEventListener("error",onErr);reject(err)};
  ws.addEventListener("message",onMsg);
  ws.addEventListener("error",onErr);
 });
}

test("Redis bus stays single-instance when disabled or URL is missing",async()=>{
 const off=await createRedisBus({enabled:false,url:"redis://127.0.0.1:6379"});
 assert.equal(off.mode,"single-instance");
 assert.equal(off.connected,false);
 off.publish({type:"chat",text:"noop"});
 await off.close();

 const noUrl=await createRedisBus({enabled:true,url:""});
 assert.equal(noUrl.mode,"single-instance");
 assert.equal(noUrl.connected,false);
 await noUrl.close();
});

test("Redis bus fans out across instances and suppresses self-echo",async()=>{
 const broker=createFakeRedisBroker();
 const receivedA=[],receivedB=[];
 const busA=await createRedisBus({
  enabled:true,url:"redis://fake:6379",channel:"test:ws",instanceId:"node-a",
  redisFactory:broker.factory,onMessage:e=>receivedA.push(e)
 });
 const busB=await createRedisBus({
  enabled:true,url:"redis://fake:6379",channel:"test:ws",instanceId:"node-b",
  redisFactory:broker.factory,onMessage:e=>receivedB.push(e)
 });

 assert.equal(busA.mode,"redis");
 assert.equal(busA.connected,true);
 assert.equal(busB.mode,"redis");
 assert.equal(busB.connected,true);

 busA.publish({type:"chat",matchId:"demo",id:"m1",text:"Six!"});
 await new Promise(r=>setTimeout(r,15));

 assert.equal(receivedA.length,0);
 assert.deepEqual(receivedB,[{type:"chat",matchId:"demo",id:"m1",text:"Six!"}]);

 await busA.close();
 await busB.close();
 const stats=broker.stats();
 assert.equal(stats.unsubscribedCount,2);
 assert.equal(stats.closedCount,4);
});

test("Redis bus falls back to single-instance mode on connection failure",async()=>{
 const errors=[];
 const failingFactory=()=>({
  on(){},
  duplicate(){return failingFactory()},
  async connect(){throw Error("ECONNREFUSED")},
  async quit(){}
 });
 const bus=await createRedisBus({
  enabled:true,url:"redis://down:6379",redisFactory:failingFactory,
  onError:e=>errors.push(String(e.message||e))
 });
 assert.equal(bus.mode,"single-instance");
 assert.equal(bus.connected,false);
 assert.ok(errors.some(m=>m.includes("falling back to single-instance")));
 await bus.close();
});

test("Two WebSocket hubs fan out live events via Redis without duplicates",async()=>{
 const broker=createFakeRedisBroker();
 const db={read:async fn=>fn({all:async()=>[{seq:0}]})};
 const sA=http.createServer(),sB=http.createServer();
 const hubA=hub(sA,db,()=>true,{redisEnabled:true,redisUrl:"redis://fake:6379",instanceId:"hub-a",redisFactory:broker.factory});
 const hubB=hub(sB,db,()=>true,{redisEnabled:true,redisUrl:"redis://fake:6379",instanceId:"hub-b",redisFactory:broker.factory});

 await Promise.all([
  hubA.ready,hubB.ready,
  new Promise(r=>sA.listen(0,"127.0.0.1",r)),
  new Promise(r=>sB.listen(0,"127.0.0.1",r))
 ]);
 assert.equal(hubA.mode(),"redis");
 assert.equal(hubB.mode(),"redis");

 const wsA=new WebSocket("ws://127.0.0.1:"+sA.address().port+"/ws?matchId=demo&since=0");
 const wsB=new WebSocket("ws://127.0.0.1:"+sB.address().port+"/ws?matchId=demo&since=0");
 const readyA=readNextJson(wsA),readyB=readNextJson(wsB);
 assert.equal((await readyA).type,"ready");
 assert.equal((await readyB).type,"ready");

 const msgsA=[],msgsB=[];
 wsA.addEventListener("message",ev=>msgsA.push(JSON.parse(ev.data)));
 wsB.addEventListener("message",ev=>msgsB.push(JSON.parse(ev.data)));

 const event={type:"chat",matchId:"demo",id:"c-99",eventId:"persisted-event-99",text:"Cross-instance hello"};
 // Each process has a DB poller, so both can publish the same persisted row.
 hubA.publish(event);hubB.publish(event);
 await new Promise(r=>setTimeout(r,40));

 assert.equal(msgsA.length,1);
 assert.equal(msgsA[0].id,"c-99");
 assert.equal(msgsB.length,1);
 assert.equal(msgsB[0].id,"c-99");

 wsA.close();wsB.close();
 await Promise.all([hubA.close(),hubB.close(),new Promise(r=>sA.close(r)),new Promise(r=>sB.close(r))]);
});
