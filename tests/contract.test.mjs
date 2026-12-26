import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test("API contracts, auth, prediction lock and scoring, chat, Ask, replay, restart",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"kb-contract-")),port=5179,base="http://127.0.0.1:"+port;
 const env={...process.env,PORT:String(port),SQLITE_PATH:join(dir,"contract.sqlite"),DATABASE_URL:"",JWT_SECRET:"test-only-strong-secret-not-for-production",BALL_INTERVAL_MS:"3000",ADMIN_EMAIL:"admin@local.test",ADMIN_PASSWORD:"TestAdmin123!",GEMINI_API_KEY:"",GROQ_API_KEY:"",CRICKETDATA_API_KEY:"",MATCH_PROVIDER:"simulator",NODE_ENV:"test"};
 let child;
 async function start(){child=spawn(process.execPath,["server/main.mjs"],{env,stdio:"pipe"});await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("startup timeout")),10000);child.stdout.on("data",data=>{if(String(data).includes("listening")){clearTimeout(timer);resolve()}});child.stderr.on("data",data=>{if(!String(data).includes("ExperimentalWarning"))process.stderr.write(data)});child.on("exit",code=>reject(Error("server exited "+code)))})}
 async function stop(){if(child&&!child.killed){child.kill();await new Promise(resolve=>child.once("exit",resolve))}}
 const req=async(path,method="GET",data,auth)=>{const response=await fetch(base+"/api"+path,{method,headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer "+auth}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:response.status,retryAfter:Number(response.headers.get("Retry-After"))||0,data:await response.json()}};
 const simulate=(admin,outcome="dot")=>req("/matches/demo/simulate","POST",{outcome},admin);
 try{
  await start();
  const health=await req("/health");assert.equal(health.status,200);assert.deepEqual(health.data,{status:"ok"});
  const signup=await req("/auth/signup","POST",{name:"Fan Tester",email:"fan@local.test",password:"ExamplePassword123!",role:"admin"});
  assert.equal(signup.status,201);assert.ok(signup.data.token);assert.deepEqual(Object.keys(signup.data.user).sort(),["email","id","name","role"]);assert.equal(signup.data.user.role,"fan");
  const fan=signup.data.token;
  assert.equal((await req("/auth/signup","POST",{name:"Fan Tester",email:"fan@local.test",password:"ExamplePassword123!"})).status,409);
  assert.equal((await req("/auth/login","POST",{email:"fan@local.test",password:"wrong-password"})).status,401);
  assert.equal((await req("/auth/login","POST",{email:"fan@local.test",password:"ExamplePassword123!"})).status,200);
  const matches=await req("/matches");assert.equal(matches.status,200);assert.ok(matches.data.matches.some(match=>match.id==="demo"));
  assert.equal((await req("/matches/missing/balls")).status,404);
  assert.equal((await req("/matches/demo/balls?since=-1")).status,400);
  assert.equal((await req("/matches/demo/simulate","POST",{})).status,401);
  assert.equal((await req("/matches/demo/simulate","POST",{},fan)).status,403);
  const adminLogin=await req("/auth/login","POST",{email:"admin@local.test",password:"TestAdmin123!"});assert.equal(adminLogin.status,200);const admin=adminLogin.data.token;

  // Complete the first over, then predict the next one before it starts.
  let current=(await req("/matches/demo/snapshot")).data;
  for(let n=0;n<8&&current.current.completedOvers.length===0;n++){assert.equal((await simulate(admin,"dot")).status,200);current=(await req("/matches/demo/snapshot")).data}
  assert.ok(current.current.completedOvers.length>0,"simulator can complete the first over");
  const snapshot=current,window=snapshot.upcoming;
  assert.ok(window);const prediction={innings:window.innings,over:window.over,bucket:"11+"};
  assert.equal((await req("/matches/demo/predictions","POST",prediction,fan)).status,201);
  assert.equal((await req("/matches/demo/predictions","POST",prediction,fan)).status,409);
  assert.equal((await req("/matches/demo/predictions","POST",{...prediction,bucket:"invalid"},fan)).status,400);
  const secondFan=(await req("/auth/signup","POST",{name:"Second Fan",email:"second@local.test",password:"ExamplePassword123!"})).data.token;
  assert.equal((await simulate(admin,"six")).status,200);
  assert.equal((await req("/matches/demo/predictions","POST",prediction,secondFan)).status,409,"prediction window closes as soon as its first delivery starts");
  for(let n=0;n<5;n++)assert.equal((await simulate(admin,"six")).status,200);
  const scored=(await req("/matches/demo/predictions","GET",undefined,fan)).data.predictions.find(p=>p.over_no===prediction.over&&p.innings===prediction.innings);
  assert.equal(scored.result,"11+");assert.equal(scored.points,10);
  const leaderboard=(await req("/matches/demo/leaderboard")).data.leaderboard,me=(await req("/auth/me","GET",undefined,fan)).data.user;assert.ok(leaderboard.some(row=>row.userId===me.id&&row.points===10));

  assert.equal((await req("/matches/demo/chat","POST",{text:"I will kill you"},secondFan)).status,422);
  for(let n=0;n<5;n++)assert.equal((await req("/matches/demo/chat","POST",{text:"Great match!"},fan)).status,201);
  const limited=await req("/matches/demo/chat","POST",{text:"One more message"},fan);assert.equal(limited.status,429);assert.ok(limited.retryAfter>0&&limited.retryAfter<=10);
  assert.equal((await req("/matches/demo/chat")).data.messages.length,5);
  assert.equal((await req("/matches/demo/chat","DELETE")).status,401);
  assert.deepEqual((await req("/matches/demo/chat","DELETE",{},fan)).data,{ok:true,count:5,clearedAll:false});
  const ask=await req("/matches/demo/ask","POST",{question:"Who is the top scorer?"},fan);assert.equal(ask.status,200);assert.equal(typeof ask.data.answer,"string");

  // Reconnect replay must precede balls published after the connection starts.
  const since=(await req("/matches/demo/snapshot")).data.seq;
  await simulate(admin,"dot");await simulate(admin,"dot");
  const socket=new WebSocket("ws://127.0.0.1:"+port+"/ws?matchId=demo&since="+since),received=[];
  const ready=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("replay timeout")),5000);socket.onmessage=event=>{const message=JSON.parse(event.data);if(message.type==="ball")received.push(message.seq);if(message.type==="ready"){clearTimeout(timer);resolve()}};socket.onerror=reject});
  await ready;await simulate(admin,"dot");await simulate(admin,"dot");
  const liveDeadline=Date.now()+3000;while(received.length<4&&Date.now()<liveDeadline)await sleep(10);
  assert.deepEqual(received,[since+1,since+2,since+3,since+4]);socket.close();await sleep(100);
  assert.equal((await req("/admin","GET",undefined,admin)).data.connections,0,"closed sockets are removed from the hub");

  const balls=(await req("/matches/demo/balls?since="+(since+1))).data.balls;
  assert.ok(balls.every(ball=>Number.isInteger(ball.seq)&&ball.seq>since+1));
  assert.deepEqual(balls.map(ball=>ball.seq),[since+2,since+3,since+4]);
  const after=(await req("/matches/demo/snapshot")).data;assert.ok(after.recent.every(ball=>typeof ball.commentary==="string"&&ball.commentary.length>0));
  await stop();await start();
  assert.ok((await req("/matches/demo/snapshot")).data.seq>=since+4,"sequence persists across restart");
 }finally{await stop();await rm(dir,{recursive:true,force:true})}
});
