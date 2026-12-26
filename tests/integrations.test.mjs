import test from "node:test";
import assert from "node:assert/strict";
import {fetchLiveMatch,toMatchState} from "../server/cricketdata.mjs";
import {llm,moderate,moderateFallback} from "../server/ai.mjs";

test("CricketData match and scorecard responses normalize into the live app state",()=>{
 const state=toMatchState({
  match:{id:"match-7",name:"New Zealand vs Sri Lanka, T20",venue:"Auckland",status:"NZ need 20 runs",matchStarted:true,matchEnded:false,teams:["New Zealand","Sri Lanka"],teamInfo:[{name:"New Zealand",shortname:"NZ"},{name:"Sri Lanka",shortname:"SL"}],score:[{inning:"New Zealand Inning 1",r:180,w:6,o:20},{inning:"Sri Lanka Inning 1",r:160,w:5,o:18.2}]},
  scorecard:{scorecard:[
   {batTeamName:"New Zealand",batsman:[{name:"Player A",run:72,ball:40,fours:6,sixes:2,outDesc:"c Keeper"}],bowler:[{name:"Bowler A",overs:"4",runs:30,wickets:2}],total:{runs:180,wickets:6,overs:"20"}},
   {batTeamName:"Sri Lanka",batsman:[{name:"Player B",run:55,ball:35,fours:4,sixes:1},{name:"Player C",run:20,ball:12,fours:2,sixes:0}],bowler:[{name:"Bowler B",overs:"3.2",runs:24,wickets:1}],total:{runs:160,wickets:5,overs:"18.2"}}
  ]}
 });
 assert.equal(state.source,"cricketdata");
 assert.equal(state.matchId,"match-7");
 assert.deepEqual(state.teams.map(team=>team.name),["New Zealand","Sri Lanka"]);
 assert.equal(state.innings,2);
 assert.equal(state.current.totalRuns,160);
 assert.equal(state.current.totalWickets,5);
 assert.equal(state.current.legalBalls,110);
 assert.equal(state.current.target,181);
 assert.equal(state.current.batters[0].name,"Player B");
 assert.equal(state.current.bowlers[0].balls,20);
 assert.equal(state.ballByBallAvailable,false);
});

test("CricketData fetch selects the requested match and degrades without scorecard access",async()=>{
 const requested=[];
 const result=await fetchLiveMatch({
  apiKey:"test-cricket-key",matchId:"match-2",baseUrl:"https://fixture.test/v1",
  fetchImpl:async(url)=>{
   requested.push(new URL(url));
   if(requested.length===1)return {ok:true,json:async()=>({status:"success",data:[{id:"match-1",matchStarted:true},{id:"match-2",matchStarted:true,teams:["A","B"],score:[]}]})};
   return {ok:false,status:403};
  }
 });
 assert.equal(result.match.id,"match-2");
 assert.equal(result.scorecard,null);
 assert.match(result.scorecardError,/HTTP 403/);
 assert.equal(requested[0].pathname,"/v1/currentMatches");
 assert.equal(requested[0].searchParams.get("apikey"),"test-cricket-key");
 assert.equal(requested[1].pathname,"/v1/match_scorecard");
 assert.equal(requested[1].searchParams.get("id"),"match-2");
});

test("Gemini requests stay server-side and parse JSON responses",async()=>{
 const previous={key:process.env.GEMINI_API_KEY,provider:process.env.AI_PROVIDER,model:process.env.AI_MODEL,fetch:globalThis.fetch};
 try{
  process.env.GEMINI_API_KEY="test-gemini-key";
  process.env.AI_PROVIDER="gemini";
  process.env.AI_MODEL="gemini-test-model";
  let request;
  globalThis.fetch=async(url,options)=>{
   request={url:new URL(url),options};
   return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'{"choice":1}'}]}}],usageMetadata:{totalTokenCount:9}})};
  };
  const result=await llm("choose",["verified"]);
  assert.deepEqual(result,{value:{choice:1},usage:9});
  assert.equal(request.url.pathname,"/v1beta/models/gemini-test-model:generateContent");
  assert.equal(request.options.headers["x-goog-api-key"],"test-gemini-key");
  assert.equal(request.url.search,"");
 }finally{
  if(previous.key===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous.key;
  if(previous.provider===undefined)delete process.env.AI_PROVIDER;else process.env.AI_PROVIDER=previous.provider;
  if(previous.model===undefined)delete process.env.AI_MODEL;else process.env.AI_MODEL=previous.model;
  globalThis.fetch=previous.fetch;
 }
});

test("Gemini moderation returns the provider decision",async()=>{
 const previous={key:process.env.GEMINI_API_KEY,provider:process.env.AI_PROVIDER,model:process.env.AI_MODEL,fetch:globalThis.fetch};
 try{
  process.env.GEMINI_API_KEY="test-gemini-key";
  process.env.AI_PROVIDER="gemini";
  process.env.AI_MODEL="gemini-test-model";
  globalThis.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{parts:[{text:'{"allowed":true,"category":"safe"}'}]}}]})});
  assert.deepEqual(await moderate("Hi"),{allowed:true,category:"safe",source:"ai"});
 }finally{
  if(previous.key===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous.key;
  if(previous.provider===undefined)delete process.env.AI_PROVIDER;else process.env.AI_PROVIDER=previous.provider;
  if(previous.model===undefined)delete process.env.AI_MODEL;else process.env.AI_MODEL=previous.model;
  globalThis.fetch=previous.fetch;
 }
});

test("chat moderation has deterministic safe and abusive fallbacks when Gemini is unavailable",async()=>{
 const previous={key:process.env.GEMINI_API_KEY,provider:process.env.AI_PROVIDER,fetch:globalThis.fetch};
 try{
  process.env.GEMINI_API_KEY="test-gemini-key";process.env.AI_PROVIDER="gemini";
  globalThis.fetch=async()=>{throw Error("provider offline")};
  assert.deepEqual(moderateFallback("Hi, great match!"),{allowed:true,category:"safe",source:"fallback"});
  assert.equal((await moderate("I will kill you" )).allowed,false);
  assert.equal((await moderate("You are an idiot" )).allowed,false);
  assert.equal((await moderate("You are a chutiya" )).allowed,false);
  assert.equal((await moderate("Nice over, well played" )).allowed,true);
 }finally{
  if(previous.key===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous.key;
  if(previous.provider===undefined)delete process.env.AI_PROVIDER;else process.env.AI_PROVIDER=previous.provider;
  globalThis.fetch=previous.fetch;
 }
});
