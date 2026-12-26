const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = n => Math.floor(n / 6) + "." + (n % 6);
const rate = (r, b) => b ? (r * 6 / b).toFixed(2) : "0.00";
const sr = (r, b) => b ? (r * 100 / b).toFixed(1) : "0.0";

// Core state
let state = null;
let history = [];
let ranks = [];
let preds = [];
let messages = [];
let answers = [];
let user = null;
let token = localStorage.getItem("kb-token");
let tab = "live";
let railTab = "predict";
let filter = "all";
let selected = null;
let windowKey = "";
let inningsView = undefined;
let matchId = "demo";
let matches = [{ id: "demo", name: "Demo match" }];

// Network & WebSocket state
let ws = null;
let last = 0;
let retries = 0;
let retry = null;
let refreshTimer = null;
let refreshVersion = 0;
let matchVersion = 0;
let hasConnectedOnce = false;
let isReplaying = false;
let replayedBalls = 0;
let catchupTimer = null;

// UI / Error / Rate-limit state
let signup = false;
let asking = false;
let chatSending = false;
let chatError = "";
let chatErrorKind = "error";
let chatCooldownUntil = 0;
let cooldownTimer = null;
let chatDraft = "";
let offline = false;
let snapshotError = "";
let chatLoadError = "";
let boardLoadError = "";
let adminError = "";
let installPrompt = null;
let lastFlashSeq = 0;
let pushState = { checked: false, supported: false, configured: false, subscribed: false, denied: false };

// Helpers
const $toast = $("#toast");
function toast(t) {
  $toast.textContent = t;
  $toast.classList.add("show");
  clearTimeout($toast.timer);
  $toast.timer = setTimeout(() => $toast.classList.remove("show"), 3500);
}

async function api(path, opts = {}) {
  const r = await fetch("/api" + path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {})
    }
  });
  let d = {};
  try { d = await r.json(); } catch {}
  if (!r.ok) {
    const err = new Error(d.error || "Request failed (" + r.status + ")");
    err.status = r.status;
    err.retryAfter = Number(r.headers.get("Retry-After")) || 0;
    throw err;
  }
  return d;
}

const post = (p, d) => api(p, { method: "POST", body: JSON.stringify(d) });
const matchPath = (action = "snapshot") =>
  "/matches/" + encodeURIComponent(matchId) + (action === "snapshot" ? "/snapshot" : "/" + action);

function setConn(stateKind, label) {
  const el = $("#connection");
  const txt = $("#connection-label");
  if (!el || !txt) return;
  el.classList.remove("online", "connecting", "offline");
  el.classList.add(stateKind);
  txt.textContent = label;
}

function showCatchup(count) {
  const banner = $("#catchup-banner");
  const txt = $("#catchup-text");
  if (!banner || !txt || count <= 0) return;
  txt.textContent = "Caught up · Replayed " + count + " missed " + (count === 1 ? "ball" : "balls") + " (since=" + Math.max(0, last - count) + ")";
  banner.hidden = false;
  clearTimeout(catchupTimer);
  catchupTimer = setTimeout(() => { banner.hidden = true; }, 5500);
}

function flashScore(ball) {
  if (!ball || ball.seq <= lastFlashSeq) return;
  lastFlashSeq = ball.seq;
  const el = $("#score");
  if (!el) return;
  let cls = "";
  if (ball.isWicket) cls = "flash-wicket";
  else if (ball.battingRuns >= 6 || ball.runs >= 6) cls = "flash-six";
  else if (ball.battingRuns === 4 || ball.runs === 4) cls = "flash-four";
  if (!cls) return;
  el.classList.remove("flash-four", "flash-six", "flash-wicket");
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 620);
}

// IndexedDB offline cache
function openCache() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("krikbuzz", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("match");
    r.onsuccess = () => resolve(r.result);
    r.onerror = reject;
  });
}
async function cache(s, id = matchId) {
  try {
    const db = await openCache();
    const tx = db.transaction("match", "readwrite");
    tx.objectStore("match").put(s, "snapshot:" + id);
    tx.oncomplete = () => db.close();
  } catch {}
}
async function cached(id = matchId) {
  try {
    const db = await openCache();
    return await new Promise(r => {
      const q = db.transaction("match").objectStore("match").get("snapshot:" + id);
      q.onsuccess = () => { db.close(); r(q.result); };
      q.onerror = () => { db.close(); r(null); };
    });
  } catch { return null; }
}

// Semantic event chips
function chipClass(b) {
  if (b.isWicket) return "wicket";
  if (b.extras || ["wide", "noBall", "bye", "legBye"].includes(b.outcome)) return "extra";
  if (b.battingRuns >= 6 || b.runs >= 6) return "six";
  if (b.battingRuns === 4 || b.runs === 4) return "four";
  if ((b.runs ?? 0) === 0) return "dot";
  return "single";
}
function chipLabel(b) {
  if (b.isWicket) return "W";
  const ex = { wide: "Wd", noBall: "Nb", bye: "B", legBye: "Lb" }[b.outcome];
  if (ex) return ex;
  return String(b.runs ?? 0);
}
function chip(b, sm = false) {
  return '<span title="' + esc(b.outcome || "delivery") + '" class="chip ' + chipClass(b) + (sm ? " sm" : "") + '">' + esc(chipLabel(b)) + "</span>";
}

function panel(title, body, extra = "") {
  return '<div class="panel"><div class="panel-head"><h2>' + title + "</h2>" + extra + "</div>" + body + "</div>";
}

function emptyState(title, desc, cta = "") {
  return '<div class="empty-state"><strong>' + esc(title) + "</strong><p>" + esc(desc) + "</p>" + cta + "</div>";
}

function errorState(title, desc, retryAttr = "data-retry") {
  return '<div class="error-state" role="alert"><strong>' + esc(title) + "</strong><p>" + esc(desc) + '</p><button type="button" ' + retryAttr + '>Try again</button></div>';
}

function skeletonPanel(lines = 3) {
  return '<div class="panel">' + Array.from({ length: lines }, (_, i) => '<div class="sk sk-line ' + (i === 0 ? "w40" : i % 2 ? "w90" : "w70") + '"></div>').join("") + "</div>";
}

// Momentum calculation (bounded 5..95%)
function momentumInfo() {
  if (!state) return { label: "AI Momentum", left: 50, text: "Calibrating…" };
  const i = state.current;
  const crr = i.legalBalls ? (i.totalRuns * 6) / i.legalBalls : 7.5;
  if (i.target) {
    const remRuns = Math.max(0, i.target - i.totalRuns);
    const remBalls = Math.max(1, 120 - i.legalBalls);
    const rrr = (remRuns * 6) / remBalls;
    const pct = Math.max(8, Math.min(92, Math.round(50 + (crr - rrr) * 7 - i.totalWickets * 2.5)));
    return {
      label: state.teams[state.innings - 1].code + " chase probability",
      left: pct,
      text: pct + "% · " + remRuns + " off " + remBalls
    };
  }
  const pct = Math.max(12, Math.min(90, Math.round(50 + (crr - 8.0) * 6 - i.totalWickets * 2.5)));
  return {
    label: state.teams[state.innings - 1].code + " momentum vs par (8.0)",
    left: pct,
    text: pct + "% · CRR " + crr.toFixed(2)
  };
}

// 2. Hero Scoreboard + Mini Scoreboard
function renderTeam(n, i, active) {
  const t = state.teams[n - 1] || { code: "T" + n, name: "Team " + n };
  return '<div class="team-block ' + (active ? "" : "other") + '">' +
    (active ? '<span class="team-code ' + esc(t.code) + '">' + esc(t.code) + "</span>" : "") +
    '<div><div class="team-name">' + esc(t.name) + "</div>" +
    '<div class="team-score tabular">' + (i ? i.totalRuns + "/" + i.totalWickets : "—") + "</div>" +
    '<div class="team-overs tabular">' + (i ? fmt(i.legalBalls) + " ov" : "Yet to bat") + "</div></div>" +
    (!active ? '<span class="team-code ' + esc(t.code) + '">' + esc(t.code) + "</span>" : "") +
    "</div>";
}

function updateMiniScore() {
  if (!state) return;
  const i = state.current;
  const team = state.teams[state.innings - 1] || { code: "IND" };
  $("#mini-match-code").textContent = team.code;
  $("#mini-score-val").textContent = i.totalRuns + "/" + i.totalWickets;
  $("#mini-overs").textContent = "(" + fmt(i.legalBalls) + ")";
  $("#mini-crr").textContent = "CRR " + rate(i.totalRuns, i.legalBalls);
  const lastBall = i.overDeliveries?.at(-1) || history[0];
  const lb = $("#mini-last-ball");
  if (lastBall) {
    lb.className = "chip sm " + chipClass(lastBall);
    lb.textContent = chipLabel(lastBall);
  } else {
    lb.className = "chip sm dot";
    lb.textContent = "—";
  }
}

function score() {
  if (!state) {
    if (snapshotError) {
      $("#score").innerHTML = errorState("Scoreboard unavailable", snapshotError, "data-retry-snapshot");
    }
    return;
  }
  const i = state.current;
  const teams = state.teams || [];
  const pillCode = $("#match-pill-code");
  if (pillCode) pillCode.textContent = teams.length >= 2 ? teams[0].code + " vs " + teams[1].code : matchId.toUpperCase();

  $("#cycle").textContent = "MATCH " + String(state.cycle).padStart(2, "0");
  $("#match-type").textContent = state.source === "cricketdata" ? "● LIVE CRICKET · CRICKETDATA" : "● SIMULATED T20 · DEMO MATCH";
  $("#match-title").textContent = (teams[0]?.name || "Team 1") + " vs " + (teams[1]?.name || "Team 2");
  $("#match-subtitle").textContent = [state.venue || "International T20", state.matchName].filter(Boolean).join(" · ");
  $("#match-footer").textContent = state.source === "cricketdata"
    ? "Live scores via CricketData · Scorecard feed"
    : "Simulated stadium match · Not an official broadcast";

  const mom = momentumInfo();
  const lastSix = history.slice(0, 6).reverse();
  const fallbackSix = (i.overDeliveries || []).slice(-6);
  const stripBalls = lastSix.length ? lastSix : fallbackSix;

  $("#score").innerHTML =
    '<div class="hero-top">' +
      '<span class="hero-badge ' + (state.result ? "result" : "") + '">● ' + (state.result ? "FINAL RESULT" : "INNINGS " + state.innings + " OF 2") + "</span>" +
      '<span class="tabular">' + (offline ? "Offline cache · " : "Updated ") + new Date(state.updatedAt || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) + "</span>" +
    "</div>" +
    '<div class="teams-row">' + renderTeam(state.innings, i, true) + renderTeam(3 - state.innings, state.previous, false) + "</div>" +
    '<div class="hero-metrics">' +
      '<div class="hero-metric"><small>Situation</small><strong class="emerald">' + esc(state.result || (i.target ? Math.max(0, i.target - i.totalRuns) + " needed from " + (120 - i.legalBalls) + " balls" : "Setting the target")) + "</strong></div>" +
      '<div class="hero-metric"><small>CRR</small><strong>' + rate(i.totalRuns, i.legalBalls) + "</strong></div>" +
      '<div class="hero-metric"><small>RRR</small><strong>' + (i.target ? rate(Math.max(0, i.target - i.totalRuns), 120 - i.legalBalls) : "—") + "</strong></div>" +
      '<div class="hero-metric"><small>' + (i.target ? "Target" : "Partnership") + "</small><strong>" + (i.target || i.partnership.runs + " (" + i.partnership.balls + ")") + "</strong></div>" +
    "</div>" +
    '<div class="momentum-wrap">' +
      '<div class="momentum-label"><span>' + esc(mom.label) + '</span><strong class="tabular">' + esc(mom.text) + "</strong></div>" +
      '<div class="momentum-bar" role="img" aria-label="Momentum bar ' + mom.left + ' percent">' +
        '<div class="momentum-fill ' + (state.innings === 2 ? "alt" : "") + '" style="width:' + mom.left + '%"></div>' +
      "</div>" +
    "</div>" +
    '<div class="last-six">' +
      '<span class="last-six-label">Last 6 balls</span>' +
      '<div class="balls">' + (stripBalls.length ? stripBalls.map(b => chip(b)).join("") : '<small>Waiting for next delivery…</small>') + "</div>" +
    "</div>";

  updateMiniScore();
}

// Tables
function batTable(i, live = false) {
  const rows = live ? [i.batters[i.striker], i.batters[i.nonStriker]].filter(Boolean) : i.batters.filter(p => p.appeared);
  return '<div class="table-wrap"><table><thead><tr><th>Batter</th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr></thead><tbody>' +
    rows.map(p =>
      "<tr><td>" + esc(p.name) + (p === i.batters[i.striker] && !i.ended ? ' <span class="emerald" aria-label="on strike">●</span>' : "") +
      (!live && p.dismissal ? '<span class="batter-meta">' + esc(p.dismissal) + "</span>" : "") +
      "</td><td><strong>" + p.runs + "</strong></td><td>" + p.balls + "</td><td>" + p.fours + "</td><td>" + p.sixes + "</td><td>" + sr(p.runs, p.balls) + "</td></tr>"
    ).join("") + "</tbody></table></div>";
}

function bowlTable(i, live = false) {
  const rows = live ? [i.bowlers[i.bowler]].filter(Boolean) : i.bowlers.filter(p => p.balls || p.runs || p.wickets);
  return '<div class="table-wrap"><table><thead><tr><th>Bowler</th><th>O</th><th>R</th><th>W</th><th>Eco</th></tr></thead><tbody>' +
    rows.map(p =>
      "<tr><td>" + esc(p.name) + "</td><td>" + fmt(p.balls) + "</td><td>" + p.runs + "</td><td><strong>" + p.wickets + "</strong></td><td>" + rate(p.runs, p.balls) + "</td></tr>"
    ).join("") + "</tbody></table></div>";
}

// Ball-by-ball Feed
function feedList(list) {
  if (!list.length) {
    return state?.source === "cricketdata" && !state?.ballByBallAvailable
      ? emptyState("Scorecard-only feed", "CricketData provides live scorecard updates for this match without ball-by-ball commentary.")
      : emptyState("No deliveries match", "Deliveries will appear here in real time as soon as the next ball is bowled.");
  }
  return '<div class="feed-list">' + list.map(b => {
    const kind = b.isWicket ? "wicket" : (b.battingRuns >= 6 || b.runs >= 6) ? "six" : (b.battingRuns === 4 || b.runs === 4) ? "four" : "";
    const tag = kind === "wicket" ? '<span class="hl-tag wicket">Wicket</span>'
      : kind === "six" ? '<span class="hl-tag six">Six</span>'
      : kind === "four" ? '<span class="hl-tag four">Four</span>' : "";
    const text = b.commentary || b.batter + " · " + (b.isWicket ? "Wicket!" : b.extraType ? b.extraType + " extra" : b.runs + (b.runs === 1 ? " run" : " runs")) + " vs " + b.bowler + ". Score " + b.totalRuns + "/" + b.totalWickets + ".";
    return '<article class="feed-row ' + (kind ? "hl-" + kind : "") + '">' +
      '<time class="tabular">' + b.over + "." + b.ball + "</time>" +
      chip(b) +
      "<div><p>" + tag + esc(text) + "</p>" +
      "<small>" + (b.commentary ? "AI-verified commentary" : "Verified delivery") + " · " + esc(state.teams[b.innings - 1]?.code || "") + "</small></div>" +
      "</article>";
  }).join("") + "</div>";
}

function viewFeed() {
  const i = state.current;
  const filtered = history.filter(b =>
    filter === "all" ? true : filter === "wickets" ? b.isWicket : (b.battingRuns >= 4 || b.runs >= 4)
  );
  const subNav = '<div class="sub-pills">' +
    ["all", "wickets", "boundaries"].map(n =>
      '<button type="button" data-filter="' + n + '" class="' + (filter === n ? "active" : "") + '">' +
      (n === "all" ? "All balls" : n === "wickets" ? "Wickets" : "4s & 6s") + "</button>"
    ).join("") +
    '<button type="button" data-go="scorecard">Scorecard</button>' +
    '<button type="button" data-go="analytics">Analytics</button>' +
    (user?.role === "admin" ? '<button type="button" data-go="admin">Admin</button>' : "") +
    "</div>";

  return panel("At the crease",
    '<div class="crease-grid">' + batTable(i, true) + bowlTable(i, true) + "</div>",
    '<span class="rules-badge tabular">Over ' + fmt(i.legalBalls) + "</span>"
  ) +
  panel("AI Ball-by-Ball Feed", subNav + feedList(filtered.slice(0, 40)), '<small class="tabular">' + history.length + " loaded</small>") +
  (i.completedOvers.length ? panel("Recent overs",
    i.completedOvers.slice(-5).reverse().map(o =>
      '<div class="over-row"><small>Over ' + o.over + '</small><div class="balls">' + o.deliveries.map(b => chip(b, true)).join("") + "</div><strong>" + o.runs + " R</strong></div>"
    ).join("")
  ) : "");
}

function viewScorecard() {
  const i = inningsView === 1 && state.previous ? state.previous : state.current;
  return panel("Full Scorecard",
    '<div class="sub-pills">' +
      '<button type="button" data-innings="' + state.innings + '" class="' + (i === state.current ? "active" : "") + '">' + esc(state.teams[state.innings - 1].name) + "</button>" +
      (state.previous ? '<button type="button" data-innings="1" class="' + (i === state.previous ? "active" : "") + '">' + esc(state.teams[0].name) + "</button>" : "") +
    "</div>" +
    '<div class="sub-title">Batting · ' + i.totalRuns + "/" + i.totalWickets + " (" + fmt(i.legalBalls) + " ov)</div>" +
    batTable(i) +
    '<p class="meta-note mt">Extras: ' + Object.entries(i.extras).map(([k, v]) => esc(k) + " " + v).join(" · ") + "</p>" +
    '<div class="sub-title">Bowling</div>' + bowlTable(i) +
    '<div class="sub-title">Fall of wickets</div>' +
    '<p class="meta-note">' + (i.fall.map(f => esc(f.batter) + " " + f.score + "/" + f.wicket + " (" + f.over + ")").join(" · ") || "No wickets fallen yet.") + "</p>" +
    '<div class="sub-title">Partnerships</div>' +
    [...i.partnerships, i.partnership].filter(p => p.players.length).map(p =>
      '<div class="rank-row"><div class="rank-info"><strong>' + esc(p.players.join(" & ")) + '</strong></div><span class="rank-pts tabular">' + p.runs + " (" + p.balls + ")</span></div>"
    ).join("") +
    (state.summaries || []).filter(s => s.innings === i.innings).map(s =>
      '<div class="sub-title">' + esc(s.summary) + "</div><ul>" + s.highlights.map(h => "<li>" + esc(h) + "</li>").join("") + "</ul>"
    ).join("")
  );
}

function viewAnalytics() {
  const i = state.current;
  const o = i.completedOvers;
  const max = Math.max(1, ...o.map(x => x.runs));
  return panel("Runs per over",
    o.length
      ? '<div class="bars">' + o.map(x => '<div class="bar-wrap" title="Over ' + x.over + ": " + x.runs + ' runs"><div class="bar" style="height:' + (x.runs / max * 100) + '%"></div><span>' + x.over + "</span></div>").join("") + "</div>"
      : emptyState("Waiting for over 1", "Runs-per-over bars appear once the first completed over finishes.")
  ) +
  panel("Cumulative run progression",
    '<canvas id="chart" aria-label="Cumulative runs by over" role="img"></canvas>' +
    '<p class="meta-note mt"><span class="emerald">■ Current innings</span> &nbsp; <span class="amber">■ Previous innings</span></p>'
  ) +
  panel("Key match stats",
    '<div class="metric-grid">' + [
      ["Fours", i.batters.reduce((a, p) => a + p.fours, 0)],
      ["Sixes", i.batters.reduce((a, p) => a + p.sixes, 0)],
      ["Wickets", i.totalWickets],
      ["Run rate", rate(i.totalRuns, i.legalBalls)],
      ["Best partnership", Math.max(i.partnership.runs, ...i.partnerships.map(p => p.runs))],
      ["Extras", Object.values(i.extras).reduce((a, b) => a + b, 0)]
    ].map(([k, v]) => '<div class="metric"><small>' + k + "</small><b>" + v + "</b></div>").join("") + "</div>"
  );
}

function draw() {
  const c = $("#chart");
  if (!c || !state) return;
  const d = devicePixelRatio || 1;
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (!w || !h) return;
  c.width = w * d;
  c.height = h * d;
  const ctx = c.getContext("2d");
  ctx.scale(d, d);
  const sets = [state.current, state.previous].filter(Boolean);
  const max = Math.max(30, ...sets.map(i => i.totalRuns));
  ctx.font = "10px system-ui";
  const borderColor = getComputedStyle(document.body).getPropertyValue("--border").trim();
  const mutedColor = getComputedStyle(document.body).getPropertyValue("--muted").trim();
  ctx.strokeStyle = borderColor;
  ctx.fillStyle = mutedColor;
  for (let n = 0; n <= 4; n++) {
    const y = 10 + (h - 30) * n / 4;
    ctx.beginPath();
    ctx.moveTo(35, y);
    ctx.lineTo(w - 10, y);
    ctx.stroke();
    ctx.fillText(Math.round(max * (1 - n / 4)), 2, y + 3);
  }
  for (let n = 0; n <= 20; n += 5) {
    ctx.fillText(n, 35 + (w - 45) * n / 20, h - 4);
  }
  sets.forEach((i, idx) => {
    ctx.strokeStyle = idx ? "#F59E0B" : "#10B981";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(35, h - 20);
    for (const o of i.completedOvers) {
      ctx.lineTo(35 + (w - 45) * o.over / 20, 10 + (h - 30) * (1 - o.total / max));
    }
    ctx.lineTo(35 + (w - 45) * i.legalBalls / 120, 10 + (h - 30) * (1 - i.totalRuns / max));
    ctx.stroke();
  });
}

// Predict card
function nextOverCountdown() {
  if (!state || state.source === "cricketdata") return "";
  const ballsInOver = state.current.legalBalls % 6;
  const ballsLeft = 6 - ballsInOver;
  const estSec = Math.max(1, ballsLeft * 3);
  return "Locks in ~" + estSec + "s (" + ballsLeft + (ballsLeft === 1 ? " ball" : " balls") + ")";
}

function predictionCard() {
  if (!state) return skeletonPanel(3);
  if (state.source === "cricketdata") {
    return panel("Over Prediction",
      emptyState("Paused on scorecard feed", "Over-runs predictions require a live ball-by-ball feed. Switch to Demo match to play.")
    );
  }
  const n = state.upcoming;
  if (!n) {
    return panel("Over Prediction", emptyState("Window closed", "The next prediction window opens when the next innings starts."), '<span class="countdown-pill">LOCKED</span>');
  }
  const key = [n.cycle, n.innings, n.over].join(":");
  if (key !== windowKey) { selected = null; windowKey = key; }
  const existing = preds.find(p => p.cycle === n.cycle && p.innings === n.innings && p.over_no === n.over);
  const myRank = ranks.find(r => r.userId === user?.id);

  return panel("Predict Over " + n.over,
    (user ? '<div class="user-rank-strip"><span>Your standing</span><strong class="tabular">' + (myRank ? "#" + myRank.rank + " · " + myRank.points + " pts (" + myRank.accuracy + "%)" : "0 pts · Unranked") + "</strong></div>" : "") +
    '<div class="meta-row">' +
      '<span class="rules-badge">10 pts exact · 3 pts adjacent</span>' +
      '<span class="countdown-pill tabular" data-countdown>' + (existing ? "LOCKED · " + esc(existing.bucket) : esc(nextOverCountdown())) + "</span>" +
    "</div>" +
    '<div class="bucket-grid">' +
      ["0-5", "6-10", "11+"].map(b =>
        '<button type="button" class="bucket ' + ((existing?.bucket || selected) === b ? "selected" : "") + '" data-bucket="' + b + '" ' + (existing ? "disabled" : "") + ">" + b + "<small>RUNS</small></button>"
      ).join("") +
    "</div>" +
    '<button type="button" class="primary full" data-predict ' + (existing ? "disabled" : "") + ">" +
      (existing ? "Prediction locked (" + esc(existing.bucket) + ")" : user ? "Lock prediction for Over " + n.over : "Sign in to predict") +
    "</button>",
    '<span class="rules-badge">' + (existing ? "LOCKED" : "OPEN") + "</span>"
  );
}

function viewPredict() {
  return predictionCard() +
    panel("Your prediction history",
      !user
        ? emptyState("Track your accuracy", "Sign in to lock over predictions and climb the live stadium board.", '<button type="button" class="primary" data-auth>Sign in</button>')
        : preds.length
          ? preds.slice(0, 20).map(p =>
              '<div class="rank-row"><span class="rank-pos">O' + p.over_no + '</span><div class="rank-info"><strong>' + esc(p.bucket) + ' runs</strong><small>Innings ' + p.innings + " · " + esc(p.result || "Pending") + '</small></div><span class="rank-pts">' + (p.points != null ? "+" + p.points + " pts" : "—") + "</span></div>"
            ).join("")
          : emptyState("No predictions yet", "Pick a bucket above before the next over begins.")
    );
}

// Leaderboard (Board)
function viewBoard() {
  if (boardLoadError) return panel("Live Leaderboard", errorState("Could not load leaderboard", boardLoadError, "data-retry-board"));
  if (state?.source === "cricketdata") return panel("Live Leaderboard", emptyState("Demo match only", "Predictions and leaderboard scoring run on ball-by-ball feeds."));
  if (!ranks.length) {
    return panel("Live Leaderboard",
      emptyState("Board is wide open", "Lock your first over prediction to claim #1 on the stadium podium.", '<button type="button" class="primary" data-go="predictions">Predict next over</button>')
    );
  }
  const top3 = ranks.slice(0, 3);
  const podiumOrder = [top3[1], top3[0], top3[2]].filter(Boolean);
  const medalLabel = r => r.rank === 1 ? "#1 Gold" : r.rank === 2 ? "#2 Silver" : "#3 Bronze";
  const podiumHtml = '<div class="podium-grid">' + podiumOrder.map(r =>
    '<div class="podium-card p' + r.rank + '"><div class="podium-medal">' + medalLabel(r) + '</div><div class="podium-name">' + esc(r.name) + (r.userId === user?.id ? " (you)" : "") + '</div><div class="podium-pts">' + r.points + ' pts</div><div class="podium-acc">' + r.accuracy + "% acc</div></div>"
  ).join("") + "</div>";

  const rowsHtml = ranks.map(r =>
    '<div class="rank-row ' + (r.userId === user?.id ? "me" : "") + '">' +
      '<span class="rank-pos">#' + r.rank + "</span>" +
      '<div class="rank-info"><strong>' + esc(r.name) + (r.userId === user?.id ? ' <span class="emerald">(you)</span>' : "") + "</strong><small>" + r.correct + "/" + r.total + " exact · " + r.accuracy + "% accuracy</small></div>" +
      '<span class="rank-pts">' + r.points + " pts</span>" +
    "</div>"
  ).join("");

  return panel("Live Leaderboard", podiumHtml + rowsHtml, '<small class="tabular">' + ranks.length + " fans</small>");
}

// Chat
function renderBubbles(list, isAi = false) {
  if (!list.length) {
    return emptyState(
      isAi ? "Ask anything about the match" : "Start the stadium chant",
      isAi ? "Pick a quick prompt above or type a question grounded in live match data." : "No messages yet. Share your take on the over!"
    );
  }
  return '<div class="conversation" id="conversation" role="log" aria-live="polite" aria-relevant="additions text">' +
    list.map(m =>
      '<div class="bubble ' + (m.mine ? "mine" : isAi ? "ai" : "") + (m.pending ? " pending" : "") + '">' +
        '<div class="bubble-meta">' + esc(m.name) + "</div>" +
        esc(m.text) +
      "</div>"
    ).join("") + "</div>";
}

function chatCooldownLeft() {
  return Math.max(0, Math.ceil((chatCooldownUntil - Date.now()) / 1000));
}

function chatCard(compact = false) {
  const cd = chatCooldownLeft();
  const len = chatDraft.length;
  const countCls = len >= 480 ? "max" : len >= 400 ? "warn" : "";
  const formatted = messages.map(m => ({
    ...m,
    mine: m.user_id === user?.id,
    name: m.name + " · " + new Date(m.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + (m.pending ? " · Moderating…" : "")
  }));

  const body = chatLoadError
    ? errorState("Chat unavailable", chatLoadError, "data-retry-chat")
    : renderBubbles(formatted) +
      (chatError ? '<div class="inline-alert ' + chatErrorKind + '" role="alert"><span>' + esc(chatError) + '</span><button type="button" class="icon-btn sm" data-dismiss-chat-err aria-label="Dismiss alert">×</button></div>' : "") +
      '<form id="chat-form" class="compose">' +
        '<input name="text" id="chat-input" aria-label="Chat message" maxlength="500" value="' + esc(chatDraft) + '" placeholder="' + (cd > 0 ? "Cooldown " + cd + "s…" : "Share your thoughts…") + '" ' + (!user || chatSending || cd > 0 ? "disabled" : "") + ">" +
        '<button type="submit" class="primary" ' + (!user || chatSending || cd > 0 ? "disabled" : "") + ">" + (chatSending ? "Checking…" : cd > 0 ? cd + "s" : "Send") + "</button>" +
      "</form>" +
      '<div class="chat-meta-row">' +
        '<span>AI moderated · 5 msg / 10s</span>' +
        '<span class="char-count ' + countCls + '" id="chat-count">' + len + "/500</span>" +
      "</div>" +
      (!user && !compact ? '<div class="chat-cta"><button type="button" class="primary full" data-auth>Sign in to join fan chat</button></div>' : "") +
      (user && !compact ? '<div class="chat-clear"><button type="button" class="btn-ghost sm" data-clear-chat ' + (chatSending ? "disabled" : "") + ">" + (user.role === "admin" ? "Clear all chat" : "Clear my messages") + "</button></div>" : "");

  return panel("Fan Chat", body, '<span class="rules-badge">AI MOD</span>');
}

// Ask AI
function askCard() {
  const prompts = ["Who is the top scorer?", "Last over summary", "Current run rate?", "Who is currently batting?"];
  return panel("Ask the Match",
    (state
      ? '<div class="chip-prompts">' + prompts.map(q => '<button type="button" data-question="' + esc(q) + '">' + esc(q) + "</button>").join("") + "</div>"
      : '<p class="meta-note mb">Waiting for live match data…</p>') +
    renderBubbles(answers, true) +
    (asking ? '<p class="status-note">Analyzing verified match stats…</p>' : "") +
    '<form id="ask-form" class="compose">' +
      '<input name="question" aria-label="Ask a match question" maxlength="500" placeholder="Ask a match question…" ' + (!state ? "disabled" : "") + ">" +
      '<button type="button" id="voice" class="icon-btn" aria-label="Dictate question" title="Voice input" ' + (!state ? "disabled" : "") + '>Mic</button>' +
      '<button type="submit" class="primary" ' + (asking || !state ? "disabled" : "") + ">Ask</button>" +
    "</form>" +
    '<div class="chat-meta-row">' +
      '<span>Grounded in current match data</span>' +
      '<div class="action-row"><button type="button" class="btn-ghost sm" id="speak">Read answer</button><button type="button" class="btn-ghost sm" id="clear-ask">Clear</button></div>' +
    "</div>",
    '<span class="rules-badge">AI</span>'
  );
}

function scrollConversation(el, stick = true) {
  if (!el) return;
  if (stick) el.scrollTop = el.scrollHeight;
}

function isNearBottom(el) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 64;
}

function updateChatMessages(forceStick = false) {
  const containers = $$(".conversation");
  if (!containers.length) return;
  const formatted = messages.map(m => ({
    ...m,
    mine: m.user_id === user?.id,
    name: m.name + " · " + new Date(m.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + (m.pending ? " · Moderating…" : "")
  }));
  const html = formatted.map(m =>
    '<div class="bubble ' + (m.mine ? "mine" : "") + (m.pending ? " pending" : "") + '">' +
      '<div class="bubble-meta">' + esc(m.name) + "</div>" +
      esc(m.text) +
    "</div>"
  ).join("");
  containers.forEach(c => {
    const stick = forceStick || isNearBottom(c);
    c.innerHTML = html;
    scrollConversation(c, stick);
  });
}

// Desktop Companion Rail (split-screen right column)
function sidebar(force = false) {
  const el = $("#sidebar");
  if (!el) return;
  if (!state) {
    el.innerHTML = skeletonPanel(4);
    return;
  }
  // Never tear down active chat/ask input or scroll position on background refreshes
  if (!force && ["chat", "ask"].includes(railTab)) {
    const hasChatUI = railTab === "chat" ? el.querySelector("#chat-form") : el.querySelector("#ask-form");
    if (hasChatUI) return;
  }
  if (!force && el.contains(document.activeElement) && document.activeElement?.tagName === "INPUT") {
    return;
  }
  const prevConv = el.querySelector(".conversation");
  const prevScrollTop = prevConv?.scrollTop ?? 0;
  const stickBottom = !prevConv || isNearBottom(prevConv);

  const showPredict = tab !== "predictions";
  const showChat = tab !== "chat";
  const showAsk = tab !== "ask";
  const available = [
    showPredict ? ["predict", "Predict"] : null,
    showChat ? ["chat", "Chat"] : null,
    showAsk ? ["ask", "Ask AI"] : null
  ].filter(Boolean);
  if (!available.some(([k]) => k === railTab)) railTab = available[0]?.[0] || "predict";

  const switcher = available.length > 1
    ? '<div class="rail-tabs" role="tablist" aria-label="Quick tools">' +
      available.map(([k, label]) =>
        '<button type="button" role="tab" aria-selected="' + (railTab === k) + '" class="' + (railTab === k ? "active" : "") + '" data-rail="' + k + '">' + label + "</button>"
      ).join("") + "</div>"
    : "";

  const activeCard = railTab === "chat" ? chatCard(true) : railTab === "ask" ? askCard() : predictionCard();
  let alertBadge = '<span class="alert-status">OFF</span>';
  let alertDesc = "Get instant push notifications whenever a wicket falls.";
  let alertBtn = '<button type="button" class="primary full" id="push">Enable wicket alerts</button>';

  if (!pushState.checked) {
    alertBadge = '<span class="alert-status">…</span>';
    alertBtn = '<button type="button" class="full" disabled>Checking status…</button>';
  } else if (!pushState.supported) {
    alertBadge = '<span class="alert-status muted">N/A</span>';
    alertDesc = "Push notifications are not supported by this browser.";
    alertBtn = '<button type="button" class="full" disabled>Unavailable</button>';
  } else if (!pushState.configured) {
    alertBadge = '<span class="alert-status warn">SETUP</span>';
    alertDesc = "Server push keys (VAPID) are not configured yet.";
    alertBtn = '<button type="button" class="full" disabled>Not configured on server</button>';
  } else if (pushState.denied) {
    alertBadge = '<span class="alert-status warn">BLOCKED</span>';
    alertDesc = "Notifications are blocked in your browser site settings.";
    alertBtn = '<button type="button" class="full" disabled>Permission blocked</button>';
  } else if (!user) {
    alertBtn = '<button type="button" class="primary full" data-auth>Sign in to enable alerts</button>';
  } else if (pushState.subscribed) {
    alertBadge = '<span class="alert-status on">ON</span>';
    alertDesc = "Wicket alerts are active for this browser.";
    alertBtn = '<button type="button" class="full" id="push">Disable wicket alerts</button>';
  }

  const alertsCard = panel("Wicket Alerts",
    '<p class="meta-note mb">' + esc(alertDesc) + "</p>" + alertBtn,
    alertBadge
  );

  $("#sidebar").innerHTML = switcher + activeCard + alertsCard;
  const nextConv = $("#sidebar .conversation");
  if (nextConv) {
    nextConv.scrollTop = stickBottom ? nextConv.scrollHeight : prevScrollTop;
  }
}

// Content router
function content(force = false) {
  if (!force && ["chat", "ask", "admin"].includes(tab) && $("#content").contains(document.activeElement) && document.activeElement?.tagName === "INPUT") {
    return;
  }
  if (!state && tab !== "chat" && tab !== "ask") {
    $("#content").innerHTML = snapshotError
      ? panel("Match unavailable", errorState("Could not load match data", snapshotError, "data-retry-snapshot"))
      : skeletonPanel(5);
    return;
  }
  const views = {
    live: viewFeed,
    scorecard: viewScorecard,
    analytics: viewAnalytics,
    predictions: viewPredict,
    chat: () => chatCard(false),
    ask: askCard,
    board: viewBoard
  };
  if (views[tab]) $("#content").innerHTML = views[tab]();
  if (tab === "analytics") requestAnimationFrame(draw);
  const c = $("#content .conversation");
  if (c) c.scrollTop = c.scrollHeight;
}

function render(force = false) {
  score();
  content(force);
  sidebar();
}

// API Operations
async function refresh() {
  const id = matchId, version = matchVersion, reqId = ++refreshVersion;
  try {
    const s = await api("/matches/" + encodeURIComponent(id) + "/snapshot");
    if (id !== matchId || version !== matchVersion || reqId !== refreshVersion) return;
    snapshotError = "";
    state = s;
    last = id === "demo" ? Math.max(last, s.seq) : 0;
    localStorage.setItem("kb-last:" + id, String(last));
    history = s.recent || [];
    offline = false;
    void cache(s, id);
    render();
  } catch (e) {
    if (id !== matchId || version !== matchVersion || reqId !== refreshVersion) return;
    snapshotError = e.message || "Network error";
    offline = true;
    setConn("offline", "Offline");
    score();
    if (!state) content(true);
  }
}

async function refreshMatches() {
  try {
    const d = await api("/matches");
    matches = d.matches || [];
    if (!matches.some(m => String(m.id) === "demo")) matches.unshift({ id: "demo", name: "Demo match" });
    const picker = $("#match-picker"), prev = matchId;
    picker.innerHTML = matches.map(m =>
      '<option value="' + esc(m.id) + '">' + esc(m.id === "demo" ? "Demo match · Always live" : (m.teams || []).map(t => t.name).join(" vs ") || m.matchName || "Live match") + "</option>"
    ).join("");
    if (matches.some(m => String(m.id) === prev)) picker.value = prev;
    else { picker.value = "demo"; if (prev !== "demo") await selectMatch("demo"); }
  } catch {}
}

async function loadChat() {
  const id = matchId, version = matchVersion;
  try {
    const d = await api("/matches/" + encodeURIComponent(id) + "/chat");
    if (id !== matchId || version !== matchVersion) return;
    chatLoadError = "";
    messages = d.messages || [];
    if (tab === "chat" && $("#content .conversation")) updateChatMessages(true);
    else if (tab === "chat") content(true);
    if (railTab === "chat" && tab !== "chat" && $("#sidebar .conversation")) updateChatMessages(true);
    else if (railTab === "chat" && tab !== "chat") sidebar(true);
  } catch (e) {
    if (id !== matchId || version !== matchVersion) return;
    chatLoadError = e.message || "Failed to load chat";
    if (tab === "chat") content(true);
  }
}

async function engagement() {
  const id = matchId, version = matchVersion;
  if (id !== "demo") { ranks = []; preds = []; return; }
  try {
    const [r, p] = await Promise.all([
      api("/matches/" + encodeURIComponent(id) + "/leaderboard"),
      user ? api("/matches/" + encodeURIComponent(id) + "/predictions") : Promise.resolve({ predictions: [] })
    ]);
    if (id !== matchId || version !== matchVersion) return;
    boardLoadError = "";
    ranks = r.leaderboard || [];
    preds = p.predictions || [];
    sidebar();
    if (tab === "predictions" || tab === "board") content(true);
  } catch (e) {
    if (id !== matchId || version !== matchVersion) return;
    boardLoadError = e.message || "Could not load leaderboard";
    if (tab === "board") content(true);
  }
}

async function selectMatch(id) {
  id = String(id);
  if (id === matchId) return;
  matchId = id;
  matchVersion++;
  const version = matchVersion;
  localStorage.setItem("kb-selected-match", id);
  last = id === "demo" ? Number(localStorage.getItem("kb-last:demo") || 0) : 0;
  history = []; messages = []; answers = []; ranks = []; preds = [];
  selected = null; windowKey = ""; inningsView = undefined; state = null;
  snapshotError = ""; chatLoadError = ""; boardLoadError = "";
  const picker = $("#match-picker");
  if (picker) picker.value = id;
  connect();
  render(true);
  await refresh();
  if (!state && version === matchVersion) {
    const saved = await cached(id);
    if (saved && version === matchVersion) {
      state = saved; history = saved.recent || []; last = id === "demo" ? saved.seq : 0; offline = true; render(true);
    }
  }
  if (tab === "chat" || railTab === "chat") void loadChat();
  if (id === "demo") void engagement();
}

// WebSocket with replay catch-up banner
function connect() {
  clearTimeout(retry);
  if (ws) ws.close();
  setConn("connecting", "Reconnecting…");
  isReplaying = hasConnectedOnce;
  replayedBalls = 0;

  const socket = new WebSocket(
    (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host +
    "/ws?matchId=" + encodeURIComponent(matchId) + "&since=" + last
  );
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    retries = 0;
    offline = false;
    setConn("online", "LIVE");
    hasConnectedOnce = true;
  };

  socket.onmessage = e => {
    if (ws !== socket) return;
    try {
      const b = JSON.parse(e.data);
      if (b.type === "ready") {
        if (isReplaying && replayedBalls > 0) showCatchup(replayedBalls);
        isReplaying = false;
        replayedBalls = 0;
        refresh();
      } else if (b.type === "matches_update") {
        refreshMatches();
      } else if (b.type === "match_update" && b.matchId === matchId) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(refresh, 25);
      } else if (b.type === "ball") {
        if (b.seq <= last) return;
        if (b.seq !== last + 1) { socket.close(); return; }
        if (isReplaying) replayedBalls++;
        last = b.seq;
        localStorage.setItem("kb-last:" + matchId, String(last));
        history = [b, ...history].slice(0, 120);
        if (!isReplaying) flashScore(b);
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(refresh, 40);
      } else if (b.type === "commentary") {
        const row = history.find(x => x.seq === b.seq);
        if (row) row.commentary = b.text;
        content();
      } else if (b.type === "chat") {
        if (!messages.some(m => m.id === b.id)) messages.push(b);
        messages = messages.slice(-100);
        if ((tab === "chat" && $("#content .conversation")) || (railTab === "chat" && tab !== "chat" && $("#sidebar .conversation"))) {
          updateChatMessages(b.user_id === user?.id);
        } else {
          if (tab === "chat") content(true);
          if (railTab === "chat" && tab !== "chat") sidebar(true);
        }
      } else if (b.type === "chat_cleared") {
        messages = b.all ? [] : messages.filter(m => m.user_id !== b.userId);
        if (tab === "chat") content(true);
        if (railTab === "chat" && tab !== "chat") sidebar(true);
      } else if (["prediction_result", "leaderboard", "prediction_locked"].includes(b.type)) {
        engagement();
      } else if (b.type === "innings_summary") {
        refresh();
      }
    } catch { socket.close(); }
  };

  socket.onclose = () => {
    if (ws !== socket) return;
    offline = true;
    setConn("connecting", "Reconnecting…");
    score();
    retry = setTimeout(connect, Math.min(15000, 500 * 2 ** Math.min(retries++, 5)) + Math.random() * 300);
  };
  socket.onerror = () => socket.close();
}

// Admin operations panel
async function admin() {
  if (!user || user.role !== "admin") {
    $("#content").innerHTML = panel("Operations & Admin",
      emptyState(
        user ? "Administrator access required" : "Sign in as administrator",
        user ? "Your current account is a Fan. Sign in with an Admin account to view server operations and simulate deliveries." : "Sign in with an administrator account to access Operations & Admin.",
        user ? '<button type="button" class="primary" data-go="live">Back to Feed</button>' : '<button type="button" class="primary" data-auth>Sign in</button>'
      ),
      '<span class="role-chip admin">RESTRICTED</span>'
    );
    return;
  }
  try {
    const d = await api("/admin");
    adminError = "";
    $("#content").innerHTML = panel("Operations & Admin",
      '<div class="metric-grid">' + [
        ["Sequence", d.state.seq],
        ["Connections", d.connections],
        ["Uptime (s)", d.uptime],
        ["Database", d.database],
        ["AI Provider", d.aiConfigured ? d.provider : "Off"],
        ["Match Feed", d.matchProvider],
        ["Live Match", d.liveMatchId || "—"],
        ["Simulator", d.simulator ? "Running" : "Paused"]
      ].map(([k, v]) => '<div class="metric"><small>' + esc(k) + "</small><b>" + esc(v) + "</b></div>").join("") + "</div>" +
      (d.simulator ? '<div class="admin-actions"><button type="button" class="primary" id="simulate">Simulate one delivery</button></div>' : "") +
      '<div class="sub-title">AI Job Queue</div><p class="meta-note">' + esc(JSON.stringify(d.queue)) + "</p>" +
      (d.errors?.length ? '<div class="sub-title">Recent Errors</div><p class="error-note">' + esc(d.errors.map(e => e.message).join(" · ")) + "</p>" : ""),
      '<span class="role-chip admin">ADMIN</span>'
    );
  } catch (e) {
    adminError = e.message;
    if (e.status === 401 || e.status === 403) {
      $("#content").innerHTML = panel("Operations & Admin",
        emptyState("Administrator access required", e.message, '<button type="button" class="primary" data-go="live">Back to Feed</button>'),
        '<span class="role-chip admin">RESTRICTED</span>'
      );
      return;
    }
    $("#content").innerHTML = panel("Operations & Admin", errorState("Admin panel unavailable", adminError, "data-retry-admin"));
  }
}

async function go(t) {
  tab = t;
  $$("#tabs button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
  if (tab === "chat") void loadChat();
  if (t === "board" || t === "predictions") void engagement();
  if (t === "admin") { await admin(); sidebar(true); return; }
  content(true);
  sidebar(true);
}

// Auth Dialog
function updateAuth() {
  $("#auth-title").textContent = signup ? "Create your account" : "Welcome back";
  $("#auth-subtitle").textContent = signup ? "Join Krikbuzz Live as a fan to chat and predict." : "Sign in to predict overs, chat live, and ask the AI.";
  $("#name-field").hidden = !signup;
  $("#name").required = signup;
  $("#role-note").hidden = !signup;
  $("#password").autocomplete = signup ? "new-password" : "current-password";
  $("#auth-submit").textContent = signup ? "Create account" : "Sign in";
  $("#auth-switch-hint").textContent = signup ? "Already have an account?" : "New to Krikbuzz Live?";
  $("#switch").textContent = signup ? "Sign in" : "Create an account";
  const tIn = $("#tab-signin"), tUp = $("#tab-signup");
  if (tIn && tUp) {
    tIn.classList.toggle("active", !signup);
    tIn.setAttribute("aria-selected", String(!signup));
    tUp.classList.toggle("active", signup);
    tUp.setAttribute("aria-selected", String(signup));
  }
  const errEl = $("#auth-error");
  errEl.hidden = true;
  errEl.textContent = "";
}
function auth() { signup = false; updateAuth(); $("#auth").showModal(); }
function accountUI() {
  const btn = $("#account");
  if (user) {
    btn.innerHTML = '<span class="role-chip ' + (user.role === "admin" ? "admin" : "fan") + '">' + esc(user.role) + "</span>" + esc(user.name.split(" ")[0]) + " · Out";
  } else {
    btn.textContent = "Sign in";
  }
  const adm = $('[data-tab="admin"]');
  if (adm) adm.hidden = user?.role !== "admin";
}

// Chat cooldown ticker
function startChatCooldown(seconds = 5) {
  chatCooldownUntil = Date.now() + seconds * 1000;
  clearInterval(cooldownTimer);
  cooldownTimer = setInterval(() => {
    if (chatCooldownLeft() <= 0) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
      if (tab === "chat") content(true);
      if (railTab === "chat") sidebar();
    } else {
      const btn = $("#chat-form button[type='submit']");
      if (btn) btn.textContent = chatCooldownLeft() + "s";
    }
  }, 500);
}

// Ask AI
async function question(q) {
  if (!user) return auth();
  if (asking || !q.trim()) return;
  const id = matchId, version = matchVersion;
  answers.push({ name: "You", text: q, mine: true });
  asking = true;
  content(true);
  if (railTab === "ask") sidebar();
  try {
    const d = await post("/matches/" + encodeURIComponent(id) + "/ask", { question: q });
    if (id === matchId && version === matchVersion) answers.push({ name: "AI · " + d.source, text: d.answer });
  } catch (e) {
    if (id === matchId && version === matchVersion) answers.push({ name: "Error", text: e.message });
  } finally {
    asking = false;
    if (id === matchId && version === matchVersion) { content(true); if (railTab === "ask") sidebar(); }
  }
}

// Push alerts
async function checkPushStatus() {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  let configured = false, subscribed = false;
  const denied = supported && Notification.permission === "denied";
  if (supported) {
    try {
      const { publicKey } = await api("/push");
      configured = Boolean(publicKey);
      const reg = await navigator.serviceWorker.ready;
      subscribed = Boolean(await reg.pushManager.getSubscription());
    } catch {}
  }
  pushState = { checked: true, supported, configured, subscribed, denied };
  if (state) sidebar();
}

async function togglePush() {
  if (!user) return auth();
  try {
    if (!pushState.supported) throw Error("Push notifications unavailable in this browser");
    const reg = await navigator.serviceWorker.ready;
    const old = await reg.pushManager.getSubscription();
    if (old) {
      await api("/push", { method: "DELETE", body: JSON.stringify({ endpoint: old.endpoint }) });
      await old.unsubscribe();
      toast("Wicket alerts disabled");
      await checkPushStatus();
      return;
    }
    const { publicKey } = await api("/push");
    if (!publicKey) throw Error("Push notifications are not configured on the server");
    if (await Notification.requestPermission() !== "granted") {
      await checkPushStatus();
      throw Error("Notification permission denied");
    }
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - publicKey.length % 4) % 4)), c => c.charCodeAt(0))
    });
    await post("/push", sub.toJSON());
    toast("Wicket alerts enabled");
    await checkPushStatus();
  } catch (e) { toast(e.message); }
}

// Event bindings
$("#account").onclick = () => {
  if (user) {
    token = null; user = null; localStorage.removeItem("kb-token"); preds = [];
    accountUI(); go("live"); toast("Signed out");
  } else auth();
};
$("#switch").onclick = () => { signup = !signup; updateAuth(); };
$("#tab-signin").onclick = () => { signup = false; updateAuth(); };
$("#tab-signup").onclick = () => { signup = true; updateAuth(); };
$("#close").onclick = () => $("#auth").close();
$("#show").onclick = () => {
  const pw = $("#password");
  pw.type = pw.type === "password" ? "text" : "password";
  $("#show").textContent = pw.type === "password" ? "Show" : "Hide";
};
$("#auth-form").onsubmit = async e => {
  e.preventDefault();
  const b = $("#auth-submit");
  const errEl = $("#auth-error");
  b.disabled = true;
  errEl.hidden = true;
  try {
    const d = await post("/auth/" + (signup ? "signup" : "login"), {
      name: $("#name").value, email: $("#email").value, password: $("#password").value
    });
    token = d.token; user = d.user;
    localStorage.setItem("kb-token", token);
    $("#auth").close(); $("#auth-form").reset();
    accountUI();
    await engagement();
    render(true);
    toast("Welcome, " + user.name);
  } catch (e) {
    errEl.textContent = e.message;
    errEl.hidden = false;
  } finally { b.disabled = false; }
};

$("#theme").onclick = () => {
  document.body.classList.toggle("light");
  localStorage.setItem("kb-theme", document.body.classList.contains("light") ? "light" : "dark");
  draw();
};
if (localStorage.getItem("kb-theme") === "light") document.body.classList.add("light");

$("#match-picker").addEventListener("change", e => selectMatch(e.target.value));
$("#catchup-dismiss").onclick = () => { $("#catchup-banner").hidden = true; };
$("#mini-score-btn").onclick = () => window.scrollTo({ top: 0, behavior: "smooth" });

// Live character count in chat
document.addEventListener("input", e => {
  if (e.target.id === "chat-input") {
    chatDraft = e.target.value;
    const cc = $("#chat-count");
    if (cc) {
      cc.textContent = chatDraft.length + "/500";
      cc.className = "char-count " + (chatDraft.length >= 480 ? "max" : chatDraft.length >= 400 ? "warn" : "");
    }
  }
});

// Delegated clicks
document.addEventListener("click", async e => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.tab) return go(b.dataset.tab);
  if (b.dataset.go) return go(b.dataset.go);
  if (b.dataset.rail) { railTab = b.dataset.rail; if (railTab === "chat" && !messages.length) void loadChat(); return sidebar(true); }
  if (b.hasAttribute("data-auth")) return auth();
  if (b.hasAttribute("data-retry-snapshot")) return refresh();
  if (b.hasAttribute("data-retry-chat")) return loadChat();
  if (b.hasAttribute("data-retry-board")) return engagement();
  if (b.hasAttribute("data-retry-admin")) return admin();
  if (b.hasAttribute("data-dismiss-chat-err")) { chatError = ""; content(true); sidebar(true); return; }
  if (b.dataset.filter) { filter = b.dataset.filter; return content(true); }
  if (b.dataset.innings) { inningsView = Number(b.dataset.innings); return content(true); }
  if (b.dataset.bucket) { selected = b.dataset.bucket; sidebar(); if (tab === "predictions") content(true); return; }
  if (b.dataset.question) return question(b.dataset.question);
  if (b.hasAttribute("data-predict")) {
    if (!user) return auth();
    if (!selected) return toast("Select a runs bucket first");
    try {
      await post(matchPath("predictions"), { innings: state.upcoming.innings, over: state.upcoming.over, bucket: selected });
      toast("Prediction locked!");
      await engagement();
    } catch (err) { toast(err.message); }
    return;
  }
  if (b.hasAttribute("data-clear-chat")) {
    if (!user) return auth();
    if (chatSending) return toast("Wait for AI moderation to finish");
    const clearAll = user.role === "admin";
    if (!confirm(clearAll ? "Clear every message in this match?" : "Delete all your messages in this match?")) return;
    try {
      const d = await api(matchPath("chat"), { method: "DELETE" });
      messages = d.clearedAll ? [] : messages.filter(m => m.user_id !== user.id);
      content(true); sidebar();
      toast(d.clearedAll ? "Chat cleared" : "Your messages deleted");
    } catch (err) { toast(err.message); }
    return;
  }
  if (b.id === "push") return togglePush();
  if (b.id === "clear-ask") { answers = []; content(true); if (railTab === "ask") sidebar(); return; }
  if (b.id === "speak") {
    const a = answers.filter(m => !m.mine).at(-1);
    if (a && "speechSynthesis" in window) speechSynthesis.speak(new SpeechSynthesisUtterance(a.text));
    else toast("Speech unavailable");
    return;
  }
  if (b.id === "voice") {
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!R) return toast("Voice input unsupported");
    if (b.rec) { b.rec.stop(); return; }
    const r = new R(); b.rec = r; r.lang = "en-IN"; b.textContent = "Stop";
    r.onresult = ev => { const inp = $("#ask-form input"); if (inp) inp.value = ev.results[0][0].transcript; };
    r.onerror = () => toast("Microphone unavailable");
    r.onend = () => { b.rec = null; b.textContent = "Mic"; };
    try { r.start(); } catch { toast("Microphone unavailable"); }
    return;
  }
  if (b.id === "simulate") {
    try { await post("/matches/demo/simulate", {}); await admin(); toast("Simulated 1 delivery"); }
    catch (err) { toast(err.message); }
  }
});

// Form submissions (chat with inline 422 & 429 feedback)
document.addEventListener("submit", async e => {
  if (e.target.id === "chat-form") {
    e.preventDefault();
    if (chatSending || chatCooldownLeft() > 0) return;
    const text = (e.target.elements.text.value || "").trim();
    if (!text) return;
    if (!user) return auth();
    chatDraft = text;
    chatError = "";
    const pending = { id: "pending-" + Date.now(), name: user.name, user_id: user.id, text, timestamp: new Date().toISOString(), pending: true };
    messages.push(pending);
    chatSending = true;
    if (tab === "chat") content(true);
    if (railTab === "chat" && tab !== "chat") sidebar(true);
    try {
      const d = await post(matchPath("chat"), { text });
      messages = messages.filter(m => m.id !== pending.id);
      if (!messages.some(m => m.id === d.message.id)) messages.push(d.message);
      chatDraft = "";
    } catch (err) {
      messages = messages.filter(m => m.id !== pending.id);
      if (err.status === 422) {
        chatErrorKind = "error";
        chatError = "Rejected by AI moderation: please keep chat respectful and free of abuse.";
      } else if (err.status === 429) {
        chatErrorKind = "warn";
        chatError = "Slow down — limit is 5 messages per 10 seconds.";
        startChatCooldown(err.retryAfter || 5);
      } else {
        chatErrorKind = "error";
        chatError = err.message || "Message could not be sent.";
      }
    } finally {
      chatSending = false;
      if (tab === "chat") content(true);
      if (railTab === "chat" && tab !== "chat") sidebar(true);
    }
    return;
  }
  if (e.target.id === "ask-form") {
    e.preventDefault();
    const inp = e.target.elements.question;
    const q = inp.value;
    inp.value = "";
    void question(q);
  }
});

// Observe Hero Scoreboard for 52px floating Mini-Scoreboard
if ("IntersectionObserver" in window) {
  const heroEl = $("#score");
  const miniEl = $("#mini-score");
  const io = new IntersectionObserver(entries => {
    const visible = entries[0]?.isIntersecting ?? true;
    if (miniEl) miniEl.hidden = visible || !state;
  }, { rootMargin: "-56px 0px 0px 0px", threshold: 0.05 });
  io.observe(heroEl);
}

// Refresh live countdown label every second
setInterval(() => {
  if (!state || state.source === "cricketdata") return;
  const cdText = nextOverCountdown();
  $$("[data-countdown]").forEach(el => {
    if (!el.textContent.startsWith("LOCKED")) el.textContent = cdText;
  });
}, 1000);

// PWA & connectivity listeners
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; $("#install").hidden = false; });
$("#install").onclick = async () => { if (installPrompt) { await installPrompt.prompt(); installPrompt = null; $("#install").hidden = true; } };
window.addEventListener("online", () => { refresh(); connect(); });
window.addEventListener("offline", () => { offline = true; setConn("offline", "Offline"); score(); });
window.addEventListener("resize", draw);

// Boot
(async () => {
  if (token) {
    try { user = (await api("/auth/me")).user; }
    catch { token = null; localStorage.removeItem("kb-token"); }
  }
  accountUI();
  await refreshMatches();
  const saved = localStorage.getItem("kb-selected-match");
  if (saved && matches.some(m => String(m.id) === saved)) matchId = saved;
  $("#match-picker").value = matchId;
  last = matchId === "demo" ? Number(localStorage.getItem("kb-last:demo") || 0) : 0;
  await refresh();
  if (!state) {
    state = await cached(matchId);
    if (state) {
      history = state.recent || []; last = matchId === "demo" ? state.seq : 0; offline = true; render(true);
    }
  }
  if (state) {
    render(true);
    if (matchId === "demo") await engagement();
  }
  void checkPushStatus();
  connect();
})();
