export const teams = [
 {code:"IND",name:"India",color:"#438BFF",players:["Rohit Sharma","Virat Kohli","Suryakumar Yadav","Shubman Gill","Hardik Pandya","Rishabh Pant","Ravindra Jadeja","Axar Patel","Jasprit Bumrah","Kuldeep Yadav","Arshdeep Singh"]},
 {code:"AUS",name:"Australia",color:"#FFB547",players:["David Warner","Travis Head","Mitchell Marsh","Glenn Maxwell","Marcus Stoinis","Tim David","Matthew Wade","Pat Cummins","Mitchell Starc","Adam Zampa","Josh Hazlewood"]}
];
export const overs = n => Math.floor(n/6)+"."+n%6;
export const rate = (r,b) => b ? +(r*6/b).toFixed(2) : 0;
export const bucket = r => r<=5?"0-5":r<=10?"6-10":"11+";
export const points = (a,b) => {const i=["0-5","6-10","11+"]; const d=Math.abs(i.indexOf(a)-i.indexOf(b)); return d===0?10:d===1?3:0};
export const names = (i) => teams[i-1].players;
export function freshInnings(i,target=null){
 return {innings:i,target,totalRuns:0,totalWickets:0,legalBalls:0,striker:0,nonStriker:1,next:2,bowler:8,freeHit:false,overStarted:false,overRuns:0,overDeliveries:[],completedOvers:[],extras:{wide:0,noBall:0,bye:0,legBye:0},batters:names(i).map(name=>({name,runs:0,balls:0,fours:0,sixes:0,dismissal:null,appeared:false})),bowlers:names(3-i).map(name=>({name,balls:0,runs:0,wickets:0,wides:0,noBalls:0})),fall:[],partnerships:[],partnership:{runs:0,balls:0,players:[names(i)[0],names(i)[1]]},ended:false};
}
export function initialState(seed=20261221){return {cycle:1,seq:0,seed:seed>>>0||1,innings:1,current:freshInnings(1),previous:null,result:null,updatedAt:null}}
function rng(s){let x=s.seed; x^=x<<13;x^=x>>>17;x^=x<<5;s.seed=x>>>0;return s.seed/4294967296}
function rotate(i){[i.striker,i.nonStriker]=[i.nonStriker,i.striker]}
function choose(s){
 const i=s.current, over=Math.floor(i.legalBalls/6), phase=over<6?1.15:over>=16?1.4:0.85, skill=i.striker<5?1.1:0.72, pressure=i.target?Math.min(1.4,Math.max(.8,rate(i.target-i.totalRuns,120-i.legalBalls)/8)):1;
 const attack=phase*skill*pressure;
 const w=[["dot",30],["one",30],["two",10],["three",1],["four",15*attack],["six",7*attack],["wicket",5*(i.striker>6?1.5:1)*pressure*(i.bowler===8?1.15:1)],["wide",3],["noBall",1],["bye",1],["legBye",1]];
 let x=rng(s)*w.reduce((a,p)=>a+p[1],0); for(const [k,v] of w){x-=v;if(x<0)return k}return "dot";
}
export function step(old, forced, stamp=new Date().toISOString()){
 const s=structuredClone(old); let lifecycle=null;
 if(s.current.ended){if(s.innings===1){s.previous=s.current;s.innings=2;s.current=freshInnings(2,s.previous.totalRuns+1);lifecycle="innings_start"}else {s.cycle++;s.innings=1;s.current=freshInnings(1);s.previous=null;s.result=null;lifecycle="match_start"}}
 const i=s.current, over=Math.floor(i.legalBalls/6), ball=i.legalBalls%6+1, first=!i.overStarted;
 const batter=i.batters[i.striker], bowler=i.bowlers[i.bowler]; batter.appeared=true;i.batters[i.nonStriker].appeared=true;
 let outcome=forced||choose(s);if(i.freeHit&&outcome==="wicket")outcome="dot";
 const isLegal=!["wide","noBall"].includes(outcome), isWicket=outcome==="wicket", extras=({wide:1,noBall:1,bye:1,legBye:1})[outcome]||0, battingRuns=({one:1,two:2,three:3,four:4,six:6})[outcome]||0;
 const runs=battingRuns+extras;
 i.totalRuns+=runs;i.overRuns+=runs;i.overStarted=true;i.partnership.runs+=runs;
 if(extras)i.extras[outcome]++;
 if(isLegal){i.legalBalls++;bowler.balls++;batter.balls++;i.partnership.balls++}
 if(outcome==="noBall"){bowler.noBalls++;i.freeHit=true}else if(outcome==="wide"){bowler.wides++}else i.freeHit=false;
 if(!["bye","legBye"].includes(outcome))bowler.runs+=runs;
 batter.runs+=battingRuns;if(battingRuns===4)batter.fours++;if(battingRuns===6)batter.sixes++;
 if(isWicket){i.totalWickets++;bowler.wickets++;batter.dismissal="b "+bowler.name;i.fall.push({wicket:i.totalWickets,score:i.totalRuns,batter:batter.name,over:overs(i.legalBalls)});i.partnerships.push({...i.partnership});if(i.next<11){i.striker=i.next++;i.batters[i.striker].appeared=true;i.partnership={runs:0,balls:0,players:[i.batters[i.striker].name,i.batters[i.nonStriker].name]}}else i.partnership={runs:0,balls:0,players:[]}}
 else if(battingRuns%2||["bye","legBye"].includes(outcome))rotate(i);
 s.seq++;s.updatedAt=stamp;
 const delivery={type:"ball",seq:s.seq,matchId:"demo",cycle:s.cycle,innings:s.innings,over,ball,runs,battingRuns,extras,extraType:extras?outcome:null,isLegal,isWicket,totalRuns:i.totalRuns,totalWickets:i.totalWickets,legalBalls:i.legalBalls,timestamp:stamp,batter:batter.name,bowler:bowler.name,outcome,dismissal:isWicket?batter.dismissal:null,freeHit:i.freeHit,firstOfOver:first};
 i.overDeliveries.push({seq:s.seq,outcome,runs,isLegal,isWicket});
 const complete=isLegal&&i.legalBalls%6===0;
 let overResult=null;
 if(complete){overResult={cycle:s.cycle,innings:s.innings,over:over+1,runs:i.overRuns,deliveries:i.overDeliveries,wickets:i.overDeliveries.filter(b=>b.isWicket).length,total:i.totalRuns};i.completedOvers.push(overResult);i.overDeliveries=[];i.overRuns=0;i.overStarted=false;rotate(i);const options=[8,10,7,9,6].filter(n=>n!==i.bowler&&i.bowlers[n].balls<24);if(options.length)i.bowler=options[(over)%options.length]}
 i.ended=i.legalBalls>=120||i.totalWickets>=10||(i.target!==null&&i.totalRuns>=i.target);
 if(i.ended&&s.innings===2){const a=s.previous.totalRuns,b=i.totalRuns;s.result=b>a?teams[1].name+" won by "+(10-i.totalWickets)+" wickets":a>b?teams[0].name+" won by "+(a-b)+" runs":"Match tied"}
 return {state:s,delivery,overResult,lifecycle,inningsEnd:i.ended,matchEnd:!!s.result};
}
export function snapshot(s){const i=s.current;const next=i.ended?(s.innings===1?{cycle:s.cycle,innings:2,over:1}:{cycle:s.cycle+1,innings:1,over:1}):{cycle:s.cycle,innings:s.innings,over:Math.floor(i.legalBalls/6)+1+(i.overStarted?1:0)};
 return {...s,id:"demo",matchId:"demo",teams:s.teams||teams,simulated:s.source!=="cricketdata",status:s.result?"completed":"live",overs:overs(i.legalBalls),currentRunRate:rate(i.totalRuns,i.legalBalls),requiredRunRate:i.target?rate(Math.max(0,i.target-i.totalRuns),120-i.legalBalls):null,runsRequired:i.target?Math.max(0,i.target-i.totalRuns):null,ballsRemaining:120-i.legalBalls,upcoming:next.over<=20?next:null};
}
export const template=b=>b.batter+" · "+(b.isWicket?"Wicket":b.extraType?b.extraType+" ("+b.extras+")":b.runs+" run"+(b.runs===1?"":"s"))+" against "+b.bowler+". "+b.totalRuns+"/"+b.totalWickets+".";

