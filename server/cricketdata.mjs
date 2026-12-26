import {initialState, snapshot, teams as demoTeams} from "../shared/rules.mjs";

const configured = () => Boolean(process.env.CRICKETDATA_API_KEY);
const API_BASE = "https://api.cricapi.com/v1";

async function request(endpoint, params, {apiKey, baseUrl = API_BASE, fetchImpl = fetch}) {
 const url = new URL(endpoint, baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
 url.searchParams.set("apikey", apiKey);
 for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
 const response = await fetchImpl(url, {signal: AbortSignal.timeout(12000)});
 if (!response.ok) throw Error("CricketData " + endpoint + " HTTP " + response.status);
 const result = await response.json();
 if (result.status !== "success") {
  const reason = label(result.reason || result.message || result.error || result.status);
  throw Error("CricketData " + endpoint + " request failed" + (reason ? ": " + reason.slice(0, 180) : ""));
 }
 return result.data;
}

export async function fetchLiveMatch({apiKey = process.env.CRICKETDATA_API_KEY, matchId = process.env.CRICKETDATA_MATCH_ID, baseUrl = API_BASE, fetchImpl = fetch} = {}) {
 if (!apiKey) throw Error("CRICKETDATA_API_KEY is required");
 const matches = await request("currentMatches", {offset: "0"}, {apiKey, baseUrl, fetchImpl});
 if (!Array.isArray(matches)) throw Error("CricketData returned an invalid match list");
 const selectedId = matchId || (process.env.MATCH_ID && process.env.MATCH_ID !== "demo" ? process.env.MATCH_ID : "");
 const match = selectedId
  ? matches.find(item => String(item.id) === String(selectedId))
  : matches.find(item => item.matchStarted && !item.matchEnded);
 if (!match) throw Error(selectedId ? "Configured CricketData match was not found" : "No live CricketData match was found");
 let scorecard = null, scorecardError = null;
 try {
  const result = await request("match_scorecard", {id: String(match.id)}, {apiKey, baseUrl, fetchImpl});
  scorecard = Array.isArray(result) ? result[0] : result;
 } catch (error) {
  scorecardError = error.message;
 }
 return {match, scorecard, scorecardError};
}

const number = value => {
 const parsed = Number(value);
 return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
};
const oversToBalls = value => {
 if (typeof value === "number" && Number.isInteger(value)) return value * 6;
 if (typeof value === "number") value = String(value);
 if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
  const [over, ball = "0"] = value.trim().split(".");
  return number(over) * 6 + Math.min(5, number(ball));
 }
 return 0;
};
const label = value => String(value ?? "").trim();

function scorecardInnings(scorecard) {
 if (!scorecard) return [];
 if (Array.isArray(scorecard.scorecard)) return scorecard.scorecard;
 if (Array.isArray(scorecard.innings)) return scorecard.innings;
 return [];
}

function makeTeams(match, cards) {
 const names = Array.isArray(match.teams) ? match.teams : [];
 const namedTeams = names.length >= 2 ? names : label(match.name).split(/\s+vs\.?\s+/i).map(label).filter(Boolean);
 const info = Array.isArray(match.teamInfo) ? match.teamInfo : [];
 return [0, 1].map(index => {
  const teamName = label(namedTeams[index] || info[index]?.name) || "Team " + (index + 1);
  const teamInfo = info.find(item => label(item.name).toLowerCase() === teamName.toLowerCase()) || info[index] || {};
  const playerNames = cards.flatMap(card => {
   const batTeam = label(card.batTeamName || card.battingTeam);
   return batTeam.toLowerCase() === teamName.toLowerCase()
    ? (card.batsman || card.batter || []).map(player => label(player.name)).filter(Boolean)
    : [];
  });
  return {...demoTeams[index], name: teamName, code: label(teamInfo.shortname || teamInfo.shortName).toUpperCase().slice(0, 3) || teamName.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 3), players: [...new Set(playerNames)].slice(0, 11)};
 });
}

function inningsData(score, card, innings, target, battingTeam, bowlingTeam) {
 const total = card?.total || {};
 const batRows = card?.batsman || card?.batter || [];
 const bowlRows = card?.bowler || card?.bowling || [];
 const sourceName = (row, ...keys) => {
  for (const key of keys) if (row?.[key] !== undefined && row[key] !== null) return row[key];
  return 0;
 };
 const batters = batRows.map(player => ({
  name: label(player.name) || "Batter",
  runs: number(sourceName(player, "run", "runs")),
  balls: number(sourceName(player, "ball", "balls")),
  fours: number(sourceName(player, "fours", "four")),
  sixes: number(sourceName(player, "sixes", "six")),
  dismissal: label(player.outDesc || player.dismissal) || null,
  appeared: true,
  isStriker: Boolean(player.isStriker || player.onStrike),
  strikeRate: number(sourceName(player, "strikeRate", "sr"))
 }));
 const appeared = batters.filter(player => !player.dismissal);
 let striker = batters.findIndex(player => player.isStriker || player.onStrike);
 if (striker < 0) striker = Math.max(0, batters.indexOf(appeared.at(-2)));
 let nonStriker = batters.findIndex((player, index) => index !== striker && !player.dismissal);
 if (nonStriker < 0) nonStriker = striker;
 const bowlers = bowlRows.map(player => ({
  name: label(player.name) || "Bowler",
  balls: oversToBalls(player.overs ?? player.o),
  runs: number(sourceName(player, "runs", "run")),
  wickets: number(sourceName(player, "wickets", "wicket")),
  wides: number(sourceName(player, "wides")),
  noBalls: number(sourceName(player, "noBalls", "noballs"))
 }));
 const scoreRuns = score?.runs ?? score?.r ?? total.runs ?? card?.runs;
 const scoreWickets = score?.wickets ?? score?.w ?? total.wickets ?? card?.wickets;
 const scoreOvers = score?.overs ?? score?.o ?? total.overs ?? card?.overs;
 const runs = number(scoreRuns);
 const wickets = number(scoreWickets);
 const legalBalls = oversToBalls(scoreOvers);
 const extras = card?.extras || {};
 const names = battingTeam.players.length ? battingTeam.players : ["Batter 1", "Batter 2"];
 const fallbackBatters = names.map(name => ({name, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null, appeared: false}));
 const allBatters = batters.length ? batters : fallbackBatters;
 if (allBatters.length === 1) allBatters.push({...fallbackBatters.find(p => p.name !== allBatters[0].name) || {name: "Batter 2", runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null, appeared: false}});
 const allBowlers = bowlers.length ? bowlers : (bowlingTeam.players.length ? bowlingTeam.players : ["Bowler"]).map(name => ({name, balls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0}));
 return {
  innings, target, totalRuns: runs, totalWickets: wickets, legalBalls,
  striker: Math.min(striker, allBatters.length - 1), nonStriker: Math.min(nonStriker, allBatters.length - 1),
  next: allBatters.length, bowler: Math.max(0, bowlers.findIndex(player => player.isBowling)),
  freeHit: false, overStarted: legalBalls % 6 !== 0, overRuns: 0, overDeliveries: [], completedOvers: [],
  extras: {wide: number(extras.wide), noBall: number(extras.noBall ?? extras.noball), bye: number(extras.bye), legBye: number(extras.legBye ?? extras.legbye)},
  batters: allBatters, bowlers: allBowlers, fall: [], partnerships: [],
  partnership: {runs: 0, balls: 0, players: appeared.slice(-2).map(player => player.name)},
  ended: false
 };
}

export function toMatchState({match, scorecard}) {
 const cards = scorecardInnings(scorecard);
 const matchTeams = makeTeams(match, cards);
 const scores = Array.isArray(match.score) ? match.score : [];
 const inningsCount = Math.max(1, Math.min(2, scores.length || cards.length || 1));
 const inningsStates = [0, 1].slice(0, inningsCount).map(index => {
  const card = cards[index] || {};
  const battingName = label(card.batTeamName || card.battingTeam);
  const battingIndex = matchTeams.findIndex(team => team.name.toLowerCase() === battingName.toLowerCase());
  const teamIndex = battingIndex < 0 ? Math.min(index, 1) : battingIndex;
  return inningsData(scores[index], card, index + 1, index === 1 ? number(scores[0]?.runs ?? scores[0]?.r) + 1 : null, matchTeams[teamIndex], matchTeams[1 - teamIndex]);
 });
 const current = inningsStates.at(-1);
 const resultText = label(match.status);
 current.ended = Boolean(match.matchEnded);
 const state = {
  ...initialState(), seq: 0, innings: inningsCount, current,
  previous: inningsStates.length > 1 ? {...inningsStates[0], ended: true} : null,
  result: match.matchEnded ? resultText || "Match completed" : null,
  updatedAt: new Date().toISOString(), teams: matchTeams,
  source: "cricketdata", matchId: String(match.id), matchName: label(match.name),
  venue: label(match.venue), scorecardAvailable: cards.length > 0,
  ballByBallAvailable: false
 };
 return {...snapshot(state), id: String(match.id), matchId: String(match.id)};
}

export {configured as cricketDataConfigured};
