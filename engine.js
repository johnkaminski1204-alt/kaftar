/* Kaftar offline engine: the phone app's stand-in for the Python server.

   A port of grader.py (normalization, grading, memory model, rewards) and
   tutor/lessons.py (lesson building, submit, dashboard). The Farsi-heavy parts
   (verb tables, ezāfe gaps) are precomputed by build_phone.py into content.json.
   Progress is kept in localStorage under "kaftar.progress".

   Keep this file in step with the Python: tests/parity/ checks they agree.
   window.LocalAPI(path, body) answers the same routes as app.py. */
(function () {
"use strict";

/* ================================================================ normalize.py */
const ZWNJ = "‌", ZWJ = "‍", KASRA = "ِ";
const CHAR_MAP = {"ك": "ک", "ي": "ی", "ى": "ی", "ە": "ه",
  "ة": "ه", "ـ": "", [ZWJ]: "", " ": " "};
for (let i = 0; i < 10; i++) CHAR_MAP[String.fromCharCode(0x660 + i)] = String.fromCharCode(0x6f0 + i);
const CHAR_RE = new RegExp("[" + Object.keys(CHAR_MAP).join("") + "]", "g");
const HARAKAT_RE = /[ً-ْٰ]/g;
const PUNCT_RE = /[،؛؟۔.,;:!?"'«»()\[\]\-–—…]/g;
// Python \w (Unicode) ~ letters, numbers, underscore. No lookbehind: older iPhones lack it.
const MI_PREFIX_RE = /(^|[^\p{L}\p{N}_؀-ۿ])(ن?می) +(?=[؀-ۿ])/gu;

function normalize(text) {
  text = String(text ?? "").replace(/ۀ|هٔ/g, "ه" + ZWNJ + "ی");
  text = text.normalize("NFKC");
  text = text.replace(CHAR_RE, c => CHAR_MAP[c]);
  // Twice: a match consumes the character before the next one.
  for (let k = 0; k < 2; k++) text = text.replace(MI_PREFIX_RE, (m, pre, mi) => pre + mi + ZWNJ);
  text = text.replace(/‌{2,}/g, ZWNJ);
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/‌+(?=\s|$)/g, "").replace(/(\s)‌+/g, "$1").replace(/^‌+/, "");
  return text;
}
const stripHarakat = t => t.replace(HARAKAT_RE, "");

/* ================================================================ grader.py */
const G_PUNCT_RE = /[،؛؟۔.,;:!?"'«»()\[\]\-–—…]/g;
function normalizeFarsi(text, {keepDiacritics = false, keepSpaces = true} = {}) {
  text = normalize(String(text ?? "").normalize("NFC"));
  if (!keepDiacritics) text = stripHarakat(text);
  text = text.split(ZWNJ).join("").replace(G_PUNCT_RE, " ").replace(/\s+/g, " ").trim();
  if (!keepSpaces) text = text.split(" ").join("");
  return text;
}
function levenshtein(a, b) {
  a = [...a]; b = [...b];
  if (a.join("") === b.join("")) return 0;
  if (a.length < b.length) [a, b] = [b, a];
  let prev = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0)));
    prev = cur;
  }
  return prev[prev.length - 1];
}
const cpLen = s => [...s].length;
function typoTolerance(target) { const n = cpLen(target.split(" ").join("")); return n <= 7 ? 1 : n <= 16 ? 2 : 3; }

const VERDICT_SCORE = {exact: 1.0, variant: 1.0, spacing: 0.95, typo: 0.8, register_mismatch: 0.6, wrong: 0.0, empty: 0.0};

/* difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes(), ported. */
function opcodes(a, b) {
  const b2j = new Map();
  b.forEach((x, i) => { if (!b2j.has(x)) b2j.set(x, []); b2j.get(x).push(i); });
  function longest(alo, ahi, blo, bhi) {
    let besti = alo, bestj = blo, bestsize = 0, j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const nj = new Map();
      for (const j of (b2j.get(a[i]) || [])) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) || 0) + 1; nj.set(j, k);
        if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
      }
      j2len = nj;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  }
  const queue = [[0, a.length, 0, b.length]], blocks = [];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      blocks.push([i, j, k]);
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const merged = []; let [i1, j1, k1] = [0, 0, 0];
  for (const [i2, j2, k2] of blocks) {
    if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2;
    else { if (k1) merged.push([i1, j1, k1]); [i1, j1, k1] = [i2, j2, k2]; }
  }
  if (k1) merged.push([i1, j1, k1]);
  merged.push([a.length, b.length, 0]);
  const ops = []; let i = 0, j = 0;
  for (const [ai, bj, size] of merged) {
    const tag = i < ai && j < bj ? "replace" : i < ai ? "delete" : j < bj ? "insert" : "";
    if (tag) ops.push([tag, i, ai, j, bj]);
    i = ai + size; j = bj + size;
    if (size) ops.push(["equal", ai, i, bj, j]);
  }
  return ops;
}
function wordDiff(answer, expected) {
  const aw = normalize(answer).split(" ").filter(Boolean), ew = normalize(expected).split(" ").filter(Boolean);
  const out = [];
  for (const [op, i1, i2, j1, j2] of opcodes(aw.map(w => normalizeFarsi(w)), ew.map(w => normalizeFarsi(w)))) {
    if (op === "equal") ew.slice(j1, j2).forEach(t => out.push({text: t, status: "ok"}));
    else { aw.slice(i1, i2).forEach(t => out.push({text: t, status: "wrong"})); ew.slice(j1, j2).forEach(t => out.push({text: t, status: "missing"})); }
  }
  return out;
}
function parseVariants(v) {
  if (typeof v === "string") v = JSON.parse(v || "[]");
  return (v || []).map(x => typeof x === "string" ? {text: x, register: "any"}
    : x && x.text ? {text: x.text, register: x.register || "any"} : null).filter(Boolean);
}
const REG_NAME = {spoken: "spoken (mohāverei)", formal: "formal (ketābi)"};
const cap = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

function gradeAnswer(answer, {formal, spoken, register = "spoken", variants = null, register_notes = null}) {
  if (register !== "spoken" && register !== "formal") throw new Error("register must be 'spoken' or 'formal'");
  answer = answer ?? "";
  const other = register === "spoken" ? "formal" : "spoken";
  const expected = register === "spoken" ? spoken : formal;
  const mains = {spoken, formal}, vs = parseVariants(variants);
  const cands = [[expected, register, false]]
    .concat(vs.filter(v => v.register === register || v.register === "any").map(v => [v.text, register, true]))
    .concat([[mains[other], other, false]])
    .concat(vs.filter(v => v.register === other).map(v => [v.text, other, true]));
  const make = (verdict, matched, reg, dist, fb, diffAgainst = null) => {
    const score = VERDICT_SCORE[verdict];
    return {verdict, correct: score > 0, score, expected, matched, matched_register: reg, distance: dist,
            feedback: fb, register_notes, diff: diffAgainst ? wordDiff(answer, diffAgainst) : []};
  };
  const key = normalizeFarsi(answer);
  if (!key) return make("empty", null, null, 0, "No answer yet. Tap the tiles or type in Persian.");
  if (/[A-Za-z]/.test(key) && !/[؀-ۿ]/.test(key))
    return make("wrong", null, null, cpLen(key), "That's Finglish. Answer in Persian script (the on-screen keyboard helps).", expected);
  for (const [text, reg, isVariant] of cands) {
    if (normalizeFarsi(text) === key) {
      if (reg === register) {
        if (!isVariant && text === expected) return make("exact", text, reg, 0, "Exactly right.");
        if (!isVariant) return make("exact", text, reg, 0, "Right.");
        return make("variant", text, reg, 0, `Correct! Also common: ${expected}`);
      }
      return make("register_mismatch", text, reg, 0,
        `Right meaning, but that's the ${REG_NAME[reg]} version. In ${REG_NAME[register]} you'd say: ${expected}`, expected);
    }
  }
  const loose = normalizeFarsi(answer, {keepSpaces: false});
  for (const [text, reg] of cands) {
    if (normalizeFarsi(text, {keepSpaces: false}) === loose) {
      if (reg !== register)
        return make("register_mismatch", text, reg, 0,
          `Right meaning, but in the ${REG_NAME[reg]} register. ${cap(REG_NAME[register])}: ${expected}`, expected);
      return make("spacing", text, reg, 0, `Right words, check the spacing between them. Expected: ${text}`, text);
    }
  }
  let best = null;
  for (const [text, reg] of cands) {
    const d = levenshtein(key, normalizeFarsi(text));
    if (best === null || d < best[0] || (d === best[0] && reg === register && best[2] !== register)) best = [d, text, reg];
  }
  const [d, text, reg] = best;
  if (d <= typoTolerance(normalizeFarsi(text))) {
    if (reg === register) return make("typo", text, reg, d, `Almost! Small typo. Expected: ${text}`, text);
    return make("register_mismatch", text, reg, d,
      `Close, and in the ${REG_NAME[reg]} register. ${cap(REG_NAME[register])}: ${expected}`, expected);
  }
  return make("wrong", null, null, d, `Not quite. Answer: ${expected}`, expected);
}
function gradeChoice(chosen, correct) {
  const ok = String(chosen) === String(correct);
  return {verdict: ok ? "exact" : "wrong", correct: ok, score: ok ? 1.0 : 0.0, expected: String(correct),
          matched: String(chosen), matched_register: null, distance: ok ? 0 : 1,
          feedback: ok ? "Right!" : "Not that one.", register_notes: null, diff: []};
}
function gradeEzafe(chosen, expected) {
  if (chosen.length !== expected.length) throw new Error("one choice per gap");
  const misses = expected.map((e, i) => i).filter(i => chosen[i] !== expected[i]);
  const g = (verdict, correct, score, dist, feedback) => ({verdict, correct, score, expected: expected.join(" "),
    matched: chosen.join(" "), matched_register: null, distance: dist, feedback, register_notes: null, diff: []});
  if (!misses.length) return g("exact", true, 1.0, 0, "Every link glued right!");
  const wrongKind = misses.filter(i => chosen[i] !== "none" && expected[i] !== "none");
  if (misses.length === 1 && wrongKind.length)
    return g("typo", true, 0.8, 1, "Right place, wrong glue: -e after a consonant, -ye after a vowel.");
  return g("wrong", false, 0.0, misses.length,
    `${misses.length} link${misses.length > 1 ? "s" : ""} off. Thing → describer → owner, glue between each.`);
}

/* ---- memory model */
const NEW_HALF_LIFE = 6.0, MIN_HALF_LIFE = 1.0, MAX_HALF_LIFE = 24.0 * 365;
const parseTs = ts => ts ? Date.parse(ts) : null;
const fmtTs = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
/* Python round(x, nd): decided on the exact binary value, ties to even.
   toFixed(nd + 60) spells out the double exactly for the numbers used here. */
function pyRound(x, nd = 0) {
  if (!isFinite(x)) return x;
  const [ip, fp = ""] = Math.abs(x).toFixed(Math.min(100, nd + 60)).split(".");
  let n = BigInt(ip + fp.slice(0, nd));
  const first = fp[nd] || "0", tail = fp.slice(nd + 1).replace(/0+$/, "");
  if (first > "5" || (first === "5" && (tail || n % 2n === 1n))) n += 1n;
  return (x < 0 ? -1 : 1) * Number(n) / Math.pow(10, nd);
}
function recallProbability(h, last, now) {
  const t = parseTs(last); if (t === null) return 0.0;
  const dh = Math.max(0, (now - t) / 3600000);
  return Math.pow(2, -dh / Math.max(h, 1e-6));
}
function updateMastery(state, correct, score = 1.0, now = Date.now()) {
  const h = Number(state.half_life_hours) || NEW_HALF_LIFE;
  const first = parseTs(state.last_reviewed_at) === null;
  const p = first ? 1.0 : recallProbability(h, state.last_reviewed_at, now);
  let streak = state.correct_streak | 0, misses = state.total_misses | 0, nh;
  if (correct) {
    nh = h * (1 + Math.max(0, Math.min(score, 1)) * (0.5 + 2 * (1 - p)) + 0.1 * Math.min(streak, 5));
    streak += 1;
  } else { nh = h * 0.4; streak = 0; misses += 1; }
  nh = Math.min(MAX_HALF_LIFE, Math.max(MIN_HALF_LIFE, nh));
  return {half_life_hours: pyRound(nh, 3), last_reviewed_at: fmtTs(now), correct_streak: streak,
          total_misses: misses, total_reviews: (state.total_reviews | 0) + 1, p_recall: pyRound(p, 4),
          half_life_before: pyRound(h, 3), next_due_at: fmtTs(now + nh * 3600000)};
}
function scaffoldingLevel(st) {
  if (!st || !st.total_reviews) return 0;
  const h = Number(st.half_life_hours);
  if (!(st.correct_streak | 0)) return 0;
  return h < 24 ? 0 : h < 24 * 7 ? 1 : 2;
}

/* ---- XP, levels, quests, streak */
const BASE_XP = 10, MAX_FREEZES = 5;
const xpForLevel = l => 25 * l * (l - 1);
function levelForXp(xp) { let l = 1; while (xp >= xpForLevel(l + 1)) l++; return l; }
const comboMultiplier = c => c >= 10 ? 2.0 : c >= 5 ? 1.5 : 1.0;
const QUEST_POOL = [["earn_xp", "Earn {t} XP", null, 20, 0], ["correct", "Get {t} answers right", 15, 15, 0],
  ["combo", "Hit a {t}-answer combo", 8, 15, 0], ["spoken", "Answer {t} in spoken Tehrani", 10, 15, 0],
  ["overdue", "Rescue {t} fading items", 5, 20, 1], ["perfect", "Get {t} answers exactly right", 10, 15, 0],
  ["lesson", "Finish {t} lessons", 2, 20, 0], ["story", "Finish {t} story", 1, 15, 0]];
const dayNum = iso => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
function seeded(n) {   // mulberry32: the same quests all day
  let a = n >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function generateDailyQuests(day, goal = 50, count = 3) {
  const rnd = seeded(dayNum(day)), pool = QUEST_POOL.slice(1);
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return [QUEST_POOL[0], ...pool.slice(0, count - 1)].map(([key, title, target, rx, rf]) => {
    const t = target === null ? goal : target;
    return {quest_date: day, quest_key: key, title: title.replace("{t}", t) + (key === "story" && t > 1 ? "s" : ""),
            target: t, progress: 0, reward_xp: rx, reward_freezes: rf, completed_at: null, claimed_at: null};
  });
}
function streakStatus(stats, today) {
  const last = stats.last_active_date, streak = stats.current_streak | 0, fz = stats.streak_freezes | 0;
  if (!last) return {status: "new", display_streak: 0, freezes_needed: 0};
  const gap = dayNum(today) - dayNum(last);
  if (gap <= 0) return {status: "done_today", display_streak: streak, freezes_needed: 0};
  if (gap === 1) return {status: "pending", display_streak: streak, freezes_needed: 0};
  const missed = gap - 1;
  if (missed <= fz) return {status: "frozen", display_streak: streak, freezes_needed: missed};
  return {status: "broken", display_streak: 0, freezes_needed: missed};
}
function applyRewards(stats, quests, ev, today, combo = 0, now = Date.now()) {
  const s = {...stats}, qs = quests.map(q => ({...q}));
  const kind = ev.kind || "answer", correct = kind === "answer" ? !!ev.correct : true;
  if (kind === "answer") combo = correct ? combo + 1 : 0;
  const multiplier = kind === "answer" ? comboMultiplier(combo) : 1.0;
  s.best_combo = Math.max(s.best_combo | 0, combo);
  let xp;
  if (kind === "answer") { xp = correct ? pyRound(BASE_XP * Number(ev.score ?? 1) * multiplier) : 0; if (correct && ev.was_overdue) xp += 2; }
  else if (kind === "lesson_complete") xp = 10 + (ev.perfect ? 10 : 0);
  else if (kind === "story_complete") xp = 5 * (ev.natural | 0) + 5;
  else throw new Error("unknown event kind " + kind);

  let streakExtended = false, freezesUsed = 0;
  if (xp > 0 && s.last_active_date !== today) {
    s.daily_xp_earned = 0;
    const st = streakStatus(s, today);
    if (st.status === "new" || st.status === "broken") s.current_streak = 1;
    else { freezesUsed = st.freezes_needed; s.streak_freezes = (s.streak_freezes | 0) - freezesUsed; s.current_streak = (s.current_streak | 0) + 1; }
    s.last_active_date = today;
    s.longest_streak = Math.max(s.longest_streak | 0, s.current_streak);
    streakExtended = true;
  }
  const goal = s.daily_goal_xp || 50;
  const before = s.last_active_date === today ? (s.daily_xp_earned | 0) : 0;
  const inc = {earn_xp: xp, correct: +(kind === "answer" && correct),
    spoken: +(kind === "answer" && correct && ev.register === "spoken"),
    overdue: +(kind === "answer" && correct && !!ev.was_overdue),
    perfect: +(kind === "answer" && (ev.verdict === "exact" || ev.verdict === "variant")),
    lesson: +(kind === "lesson_complete"), story: +(kind === "story_complete")};
  let questXp = 0; const completed = [];
  for (const q of qs) {
    if (q.completed_at) continue;
    q.progress = q.quest_key === "combo" ? Math.max(q.progress | 0, combo) : (q.progress | 0) + (inc[q.quest_key] || 0);
    if (q.progress >= q.target) {
      q.progress = q.target; q.completed_at = q.claimed_at = fmtTs(now);
      questXp += q.reward_xp | 0;
      s.streak_freezes = Math.min(MAX_FREEZES, (s.streak_freezes | 0) + (q.reward_freezes | 0));
      completed.push(q.title);
    }
  }
  const total = xp + questXp;
  if (total) s.daily_xp_earned = before + total;
  const oldLevel = s.level || 1;
  s.xp = (s.xp | 0) + total; s.level = levelForXp(s.xp); s.updated_at = fmtTs(now);
  return {stats: s, quests: qs, xp_gained: xp, quest_xp: questXp, combo, multiplier, leveled_up: s.level > oldLevel,
          level: s.level, streak_extended: streakExtended, freezes_used: freezesUsed,
          goal_reached_now: before < goal && goal <= before + total, quests_completed: completed};
}

/* ================================================================ content + progress */
const STORE_KEY = "kaftar.progress";
let C = null, P = null;       // content, progress
const idx = {};

function freshProgress() {
  return {version: 1, created_at: fmtTs(Date.now()),
    stats: {xp: 0, level: 1, current_streak: 0, longest_streak: 0, streak_freezes: 1, last_active_date: null,
      daily_goal_xp: 50, daily_xp_earned: 0, best_combo: 0, sound_effects_enabled: 1, voice_audio_enabled: 1,
      translit_style: "finglish", preferred_register: "spoken", updated_at: fmtTs(Date.now())},
    mastery: {}, quests: {}, story_runs: [], review_log: []};
}
function loadProgress() {
  try { const raw = localStorage.getItem(STORE_KEY); if (raw) { const p = JSON.parse(raw); if (p && p.stats && p.mastery) return p; } }
  catch (e) { console.warn("progress unreadable, starting fresh", e); }
  return freshProgress();
}
function save() {
  // Keep storage small: two weeks of quests, the last 1000 reviews.
  const keep = Object.keys(P.quests).sort().slice(-14); P.quests = Object.fromEntries(keep.map(k => [k, P.quests[k]]));
  if (P.review_log.length > 1000) P.review_log = P.review_log.slice(-1000);
  localStorage.setItem(STORE_KEY, JSON.stringify(P));
}
async function ready() {
  if (C) return;
  const r = await fetch("content.json", {cache: "no-cache"}).catch(() => fetch("content.json"));
  if (!r.ok) throw new Error("Could not load the course (content.json).");
  C = await r.json();
  idx.unitById = new Map(C.units.map(u => [u.id, u]));
  idx.sentence = new Map(C.sentences.map(s => [s.id, s]));
  idx.verb = new Map(C.verbs.map(v => [v.id, v]));
  idx.letter = new Map(C.letters.map(l => [l.id, l]));
  idx.pair = new Map(C.pairs.map(p => [p.id, p]));
  idx.story = new Map(C.stories.map(s => [s.id, s]));
  idx.byUid = new Map();
  for (const [kind, list] of [["sentence", C.sentences], ["lexeme", C.verbs], ["letter", C.letters], ["pair", C.pairs]])
    for (const x of list) idx.byUid.set(x.uid, [kind, x.id]);
  idx.uidOf = (kind, id) => ({sentence: idx.sentence, lexeme: idx.verb, letter: idx.letter, pair: idx.pair}[kind].get(id) || {}).uid;
  P = loadProgress();
}

const now = () => Date.now();
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const mkey = (uid, skill) => uid + "#" + skill;
function getMastery(kind, id, skill) { const uid = idx.uidOf(kind, id); return uid ? P.mastery[mkey(uid, skill)] || null : null; }
/* Mastery rows for items that still exist in the course, with recall p now. */
function masteryRows(t) {
  const out = [];
  for (const [k, m] of Object.entries(P.mastery)) {
    if (!m.last_reviewed_at) continue;
    const cut = k.lastIndexOf("#"), ref = idx.byUid.get(k.slice(0, cut));
    if (!ref) continue;
    out.push({...m, kind: ref[0], item_id: ref[1], skill: k.slice(cut + 1), key: k,
              p: recallProbability(m.half_life_hours, m.last_reviewed_at, t)});
  }
  return out;
}
function ensureQuests(today, goal) {
  if (!P.quests[today]) P.quests[today] = generateDailyQuests(today, goal);
  return P.quests[today];
}

/* ================================================================ lessons.py */
const PLACEHOLDER = ".placeholder.";
const TENSE_UNITS = {present: ["present", "imperative"], past_simple: ["past"], subjunctive: ["subjunctive"]};
const TILE_PUNCT = /[،؛؟۔.,;:!?"«»()]/g;
const url = p => p ? "static/" + p : null;
const hasReal = p => !!p && !p.includes(PLACEHOLDER);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sample = (a, n) => shuffle(a.slice()).slice(0, n);
const choice = a => a[Math.floor(Math.random() * a.length)];
class LessonError extends Error {}

function audioFields(row, reg) {
  const main = reg === "spoken" ? row.spoken_audio_path : row.formal_audio_path;
  const slow = reg === "spoken" ? row.spoken_slow_audio_path : row.formal_slow_audio_path;
  return {formal_audio_url: url(row.formal_audio_path), spoken_audio_url: url(row.spoken_audio_path),
    audio_url: url(main), slow_audio_url: url(slow), formal_slow_audio_url: url(row.formal_slow_audio_path),
    spoken_slow_audio_url: url(row.spoken_slow_audio_path), audio_placeholder: !!(main && main.includes(PLACEHOLDER))};
}
const singleAudio = p => ({audio_url: url(p), slow_audio_url: null, audio_placeholder: !!(p && p.includes(PLACEHOLDER))});
const text = (s, reg) => reg === "spoken" ? s.spoken_farsi : s.formal_farsi;
const translit = (s, reg) => reg === "spoken" ? s.transliteration : s.formal_transliteration;
const conj = (verb, tense, person, reg, neg) => {
  const c = verb.conj[`${tense}|${person}|${reg}|${neg ? 1 : 0}`];
  return c ? {text: c[0], translit: c[1], pronoun: c[2], pronoun_translit: c[3]} : null;
};

function unitProgress() {
  const seen = new Set(masteryRows(now()).map(r => r.kind + ":" + r.item_id));
  const per = new Map(C.units.map(u => [u.id, {total: 0, seen: 0}]));
  for (const [kind, list] of [["sentence", C.sentences], ["letter", C.letters], ["pair", C.pairs]])
    for (const x of list) { const s = per.get(x.unit_id); if (!s) continue; s.total++; if (seen.has(kind + ":" + x.id)) s.seen++; }
  const runs = new Set(P.story_runs.map(r => r.story));
  let current = null;
  const units = C.units.map(u0 => {
    const u = {...u0}, s = per.get(u.id);
    u.total_items = s.total; u.seen_items = s.seen;
    u.progress = s.total ? pyRound(s.seen / s.total, 3) : 0.0;
    const st = C.stories.filter(x => x.unit_id === u.id);
    u.stories = st.length; u.stories_done = st.filter(x => runs.has(x.uid)).length;
    if (current === null && s.seen < s.total) current = u.slug;
    return u;
  });
  units.forEach(u => u.current = u.slug === current);
  return units;
}
function currentUnit(slug) {
  const units = unitProgress();
  if (!units.length) throw new LessonError("no units in the course");
  if (slug) { const u = units.find(x => x.slug === slug); if (!u) throw new LessonError(`unknown unit '${slug}'`); return u; }
  return units.find(u => u.current) || units[units.length - 1];
}
function unlockedTenses(maxOrder) {
  const t = [];
  for (const u of C.units) if (TENSE_UNITS[u.slug] && u.sort_order <= maxOrder) t.push(...TENSE_UNITS[u.slug]);
  return t.length ? t : ["present"];
}

function tiles(s, reg, distractors = 3) {
  const words = normalize(text(s, reg)).split(" ").map(w => w.replace(TILE_PUNCT, "")).filter(Boolean);
  const groups = {}; let gid = 0;
  const bare = words.map(stripHarakat);
  for (const link of s.links) {
    if (link.role !== "compound_verb") continue;
    const surface = reg === "spoken" ? link.spoken_surface : link.formal_surface;
    if (!surface) continue;
    const parts = normalize(surface).split(" ").map(p => stripHarakat(p.replace(TILE_PUNCT, "")));
    for (let i = 0; i + parts.length <= words.length; i++) {
      if (parts.every((p, k) => bare[i + k] === p)) { gid++; parts.forEach((_, k) => groups[i + k] = gid); break; }
    }
  }
  const out = words.map((w, i) => ({text: w, group: groups[i] ?? null}));
  const answerBare = new Set(bare);
  const pool = new Set();
  for (const o of C.sentences) {
    if (o.id === s.id || o.unit_id !== s.unit_id) continue;
    for (const w of normalize(text(o, reg)).split(" ")) { const t = w.replace(TILE_PUNCT, ""); if (t && !answerBare.has(stripHarakat(t))) pool.add(t); }
  }
  shuffle([...pool]).slice(0, distractors).forEach(w => out.push({text: w, group: null}));
  return shuffle(out);
}
function dialogueContext(s, reg) {
  if (!s.dialogue_id) return null;
  const prev = C.sentences.find(x => x.dialogue_id === s.dialogue_id && x.dialogue_turn === s.dialogue_turn - 1);
  return {scene: s.dialogue_context, speaker: s.speaker, previous: prev ? {speaker: prev.speaker, farsi: text(prev, reg),
    translit: translit(prev, reg), english: prev.english, ...audioFields(prev, reg)} : null};
}
function clozeLink(s) {
  return s.links.filter(l => (l.pos === "verb" || l.pos === "compound_verb") && l.formal_surface && l.spoken_surface)
    .sort((a, b) => a.position - b.position)[0] || null;
}
function sentenceItem(s, skill, reg, scaffold) {
  const other = reg === "spoken" ? "formal" : "spoken";
  const base = {ref: {kind: "sentence", id: s.id, skill}, english: s.english, register: reg, unit_id: s.unit_id,
    scaffold, register_notes: s.register_notes, compound_verbs: s.compound_verbs, ...audioFields(s, reg)};
  if (skill === "recognize") {
    const others = shuffle(C.sentences.filter(x => x.id !== s.id))
      .sort((a, b) => (b.unit_id === s.unit_id) - (a.unit_id === s.unit_id)).slice(0, 12).map(x => x.english);
    const options = shuffle([s.english, ...sample(others, Math.min(3, others.length))]);
    return {...base, type: "recognize", input: "choice", farsi: text(s, reg), translit: translit(s, reg),
            vowelized: reg === "formal" ? s.farsi_vowelized : null, options};
  }
  if (skill === "listen") return {...base, type: "dictation", input: "tiles", tiles: tiles(s, reg, 2)};
  let exercise = skill === "produce" ? s.exercise_type : "register_swap";
  if (exercise === "ezafe")
    return {...base, type: "ezafe", input: "ezafe", words: s.ezafe_words, gap_count: s.ezafe_gaps.length,
            translit: scaffold === 0 ? s.formal_transliteration : null, spoken_hint: s.spoken_farsi};
  if (exercise === "cloze") {
    const link = clozeLink(s), verb = link && idx.verb.get(link.lexeme_id);
    if (link && verb) {
      const surface = reg === "spoken" ? link.spoken_surface : link.formal_surface, t = text(s, reg);
      const blanked = t.includes(surface) ? t.replace(surface, "_____") : t;
      const opts = new Set([surface]);
      for (const p of C.persons) for (const neg of [false, true]) { const c = conj(verb, "present", p, reg, neg); if (c) opts.add(c.text); }
      opts.delete(surface);
      const sorted = [...opts].sort();
      const choices = shuffle([...sample(sorted, Math.min(3, sorted.length)), surface]);
      base.ref.position = link.position;
      return {...base, type: "cloze", input: scaffold < 2 ? "choice" : "typing", farsi_blanked: blanked,
              verb: verb.lemma, verb_translit: verb.transliteration, verb_english: verb.english, options: choices};
    }
    exercise = "translate";
  }
  const item = {...base, type: ["translate", "dialogue", "register_swap"].includes(exercise) ? exercise : "translate",
                input: scaffold < 2 ? "tiles" : "typing"};
  item.tiles = tiles(s, reg);
  if (item.type === "dialogue") item.dialogue = dialogueContext(s, reg);
  if (item.type === "register_swap") {
    item.prompt_register = other; item.prompt_farsi = text(s, other); item.prompt_translit = translit(s, other);
    item.prompt_vowelized = other === "formal" ? s.farsi_vowelized : null; item.prompt_audio_url = audioFields(s, other).audio_url;
  }
  if (scaffold === 0) item.hint_translit = translit(s, reg);
  return item;
}
const LETTER_PUBLIC = ["id", "kind", "letter", "name", "name_translit", "sound", "connects_left", "form_isolated",
  "form_initial", "form_medial", "form_final", "example_word", "example_vowelized", "example_translit", "example_english", "notes"];
const letterPublic = l => Object.fromEntries(LETTER_PUBLIC.map(k => [k, l[k]]));
function letterItem(l, scaffold) {
  const others = sample(C.letters.filter(x => x.id !== l.id && x.kind === l.kind), 3);
  const position = l.kind === "letter" ? choice(["isolated", "initial", "medial", "final"]) : "isolated";
  const mode = choice(["shape_to_name", "name_to_shape"]);
  return {ref: {kind: "letter", id: l.id, skill: "recognize"}, type: "letter", input: "choice", mode, position, scaffold,
    letter: letterPublic(l), options: shuffle([l, ...others]).map(o => ({id: o.id, shape: mode === "name_to_shape" ? o["form_" + position] : null,
      name: o.name, name_translit: o.name_translit, sound: o.sound})), ...singleAudio(l.audio_path)};
}
function pairItem(p, scaffold) {
  const target = choice(["a", "b"]), path = target === "a" ? p.audio_a_path : p.audio_b_path, real = hasReal(path);
  return {ref: {kind: "pair", id: p.id, skill: "listen", target}, type: "minimal_pair", input: "choice", scaffold,
    mode: real ? "listen" : "read", say: real ? null : (target === "a" ? p.translit_a : p.translit_b), contrast: p.contrast,
    options: [{key: "a", word: p.word_a, translit: p.translit_a, english: p.english_a},
              {key: "b", word: p.word_b, translit: p.translit_b, english: p.english_b}], ...singleAudio(path)};
}
function conjugateItem(v, tenses, reg, scaffold) {
  // A tense whose table is empty for this verb (rare) falls back to present.
  let tense = choice(tenses);
  const persons = tense === "imperative" ? C.imperative_persons : C.persons;
  let person = choice(persons), negative = Math.random() < 0.25;
  let target = conj(v, tense, person, reg, negative);
  if (!target) { tense = "present"; person = choice(C.persons); negative = false; target = conj(v, tense, person, reg, false); }
  const opts = new Set([target.text]);
  for (const p of (tense === "imperative" ? C.imperative_persons : C.persons))
    for (const neg of [false, true]) { const c = conj(v, tense, p, reg, neg); if (c) opts.add(c.text); }
  opts.delete(target.text);
  const sorted = [...opts].sort();
  return {ref: {kind: "lexeme", id: v.id, skill: "produce", tense, person, negative}, type: "conjugate",
    input: scaffold < 2 ? "choice" : "typing", register: reg, scaffold, verb: v.lemma, verb_translit: v.transliteration,
    verb_english: v.english, tense, person, person_label: C.person_labels[person], negative,
    pronoun: target.pronoun, pronoun_translit: target.pronoun_translit,
    options: shuffle([...sample(sorted, Math.min(3, sorted.length)), target.text])};
}
function storyItem(st) {
  return {ref: {kind: "story", id: st.id, skill: "story"}, type: "story", input: "story", title: st.title, context: st.context,
    start: st.start_node, scaffold: 0, nodes: st.nodes.map(n => ({key: n.node_key, speaker: n.speaker, farsi: n.spoken_farsi,
      translit: n.translit, english: n.english, end: !!n.is_end, ...singleAudio(n.audio_path),
      choices: n.choices.map(c => ({farsi: c.spoken_farsi, translit: c.translit, english: c.english,
        natural: !!c.is_natural, feedback: c.feedback, next: c.next_node_key}))}))};
}

const TYPE_DIFFICULTY = {letter: 1, recognize: 1, minimal_pair: 1, cloze: 2, conjugate: 2, ezafe: 2, translate: 3,
  dialogue: 3, dictation: 4, register_swap: 4, story: 5};
function itemDifficulty(it) {
  let d = TYPE_DIFFICULTY[it.type] ?? 3;
  if (it.input === "typing") d += 1;
  return d - (it.scaffold === 0 && d > 1 ? 1 : 0) + (it.is_new === false && d >= 3 ? 1 : 0);
}
function lessonPayload(unit, reg, items, mode) {
  items.forEach(it => { it.difficulty = itemDifficulty(it); it.retry_on_miss = it.type !== "story"; });
  items = items.map((it, i) => [it, i]).sort((a, b) => ((a[0].type === "story") - (b[0].type === "story"))
    || (a[0].difficulty - b[0].difficulty) || (a[1] - b[1])).map(x => x[0]);
  const u = {}; for (const k of ["id", "slug", "title", "title_farsi", "description", "grammar_note", "can_do", "progress"]) u[k] = unit[k] ?? null;
  return {unit: u, register: reg, mode, items};
}
function newMaterial(unit, rows, budget) {
  if (budget <= 0) return [];
  const have = new Map(rows.map(r => [`${r.kind}:${r.item_id}:${r.skill}`, r]));
  const seenItems = new Set(rows.map(r => `${r.kind}:${r.item_id}`));
  const out = [], newCap = Math.max(2, Math.floor(budget * 2 / 3));
  for (const l of C.letters.filter(x => x.unit_id === unit.id))
    if (!seenItems.has("letter:" + l.id) && out.length < newCap) out.push(["letter", l.id, "recognize"]);
  const lettersSeen = [...seenItems].filter(k => k.startsWith("letter:")).length;
  if (lettersSeen >= 8)
    for (const p of C.pairs.filter(x => x.unit_id === unit.id))
      if (!seenItems.has("pair:" + p.id) && out.length < newCap) out.push(["pair", p.id, "listen"]);
  // ORDER BY dialogue_id IS NULL, dialogue_id, dialogue_turn, id
  const sents = C.sentences.filter(s => s.unit_id === unit.id).sort((a, b) =>
    ((a.dialogue_id === null) - (b.dialogue_id === null)) || String(a.dialogue_id ?? "").localeCompare(String(b.dialogue_id ?? ""))
    || ((a.dialogue_turn ?? 0) - (b.dialogue_turn ?? 0)) || (a.id - b.id));
  for (const s of sents) if (!seenItems.has("sentence:" + s.id) && out.length < newCap) out.push(["sentence", s.id, "recognize"]);
  for (const s of sents) {
    if (out.length >= budget) break;
    const rec = have.get(`sentence:${s.id}:recognize`), prod = have.get(`sentence:${s.id}:produce`);
    if (rec && rec.correct_streak >= 1 && !prod) out.push(["sentence", s.id, "produce"]);
    else if (prod && prod.half_life_hours >= 24) {
      if (s.spoken_key !== s.formal_key && s.exercise_type !== "register_swap" && !have.has(`sentence:${s.id}:register`))
        out.push(["sentence", s.id, "register"]);
      else if (hasReal(s.spoken_audio_path) && !have.has(`sentence:${s.id}:listen`)) out.push(["sentence", s.id, "listen"]);
    }
  }
  if (out.length < budget) {
    const metSentences = new Set(rows.filter(r => r.kind === "sentence").map(r => r.item_id));
    const verbIds = new Set();
    for (const s of C.sentences) if (metSentences.has(s.id))
      for (const l of s.links) if (l.pos === "verb" || l.pos === "compound_verb") verbIds.add(l.lexeme_id);
    for (const id of [...verbIds].sort((a, b) => a - b))
      if (idx.verb.has(id) && !have.has(`lexeme:${id}:produce`) && out.length < budget) out.push(["lexeme", id, "produce"]);
  }
  return out.slice(0, budget);
}
function buildItem(kind, id, skill, reg, mastery, tenses) {
  const scaffold = scaffoldingLevel(mastery);
  if (kind === "sentence") {
    const s = idx.sentence.get(id); if (!s) return null;
    if (skill === "listen" && !hasReal(reg === "spoken" ? s.spoken_audio_path : s.formal_audio_path))
      skill = s.spoken_key !== s.formal_key ? "register" : "produce";
    return sentenceItem(s, skill, reg, scaffold);
  }
  if (kind === "letter") { const l = idx.letter.get(id); return l ? letterItem(l, scaffold) : null; }
  if (kind === "pair") { const p = idx.pair.get(id); return p ? pairItem(p, scaffold) : null; }
  if (kind === "lexeme") { const v = idx.verb.get(id); return v ? conjugateItem(v, tenses, reg, scaffold) : null; }
  return null;
}
function buildLesson({unit: slug = null, size = 12, register = null, mode = "mixed"} = {}) {
  const t = now();
  register = register || P.stats.preferred_register;
  if (register !== "spoken" && register !== "formal") throw new LessonError("register must be spoken or formal");
  size = Math.max(4, Math.min(size | 0, 30));
  const unit = currentUnit(slug), items = [];
  if (mode === "story") {
    const stories = C.stories.filter(s => s.unit_id === unit.id);
    if (!stories.length) throw new LessonError("this unit has no story yet");
    items.push(storyItem(choice(stories)));
    return lessonPayload(unit, register, items, mode);
  }
  const rows = masteryRows(t).sort((a, b) => a.p - b.p);
  const due = rows.filter(r => r.p < 0.5);
  const budget = mode === "review" ? size : Math.max(Math.floor(size / 2), size - 6);
  let reviews = due.slice(0, budget);
  if (mode === "review" && reviews.length < size) reviews = reviews.concat(rows.filter(r => !reviews.includes(r)).slice(0, size - reviews.length));
  let fresh = [];
  if (mode === "mixed") {
    fresh = newMaterial(unit, rows, size - reviews.length);
    if (reviews.length + fresh.length < size)
      reviews = reviews.concat(rows.filter(r => !reviews.includes(r)).slice(0, size - reviews.length - fresh.length));
  }
  const tenses = unlockedTenses(unit.sort_order);
  for (const r of reviews) {
    const it = buildItem(r.kind, r.item_id, r.skill, register, r, tenses);
    if (it) items.push(Object.assign(it, {is_new: false, p_recall: pyRound(r.p, 3), was_overdue: r.p < 0.5}));
  }
  shuffle(items);
  for (const [kind, id, skill] of fresh) {
    const it = buildItem(kind, id, skill, register, null, tenses);
    if (it) items.push(Object.assign(it, {is_new: true, p_recall: null, was_overdue: false}));
  }
  if (mode === "mixed" && unit.progress >= 0.7) {
    const runs = new Set(P.story_runs.map(r => r.story));
    const st = C.stories.find(s => s.unit_id === unit.id && !runs.has(s.uid));
    if (st) items.push(storyItem(st));
  }
  return lessonPayload(unit, register, items, mode);
}

function answerText(b) {
  if (b.answer != null) return String(b.answer);
  if (b.choice != null) return String(b.choice);
  if (b.tiles && b.tiles.length) return b.tiles.join(" ");
  return "";
}
function submit(b) {
  const t = now(), today = localToday();
  const ref = b.ref || {}, kind = ref.kind, reg = b.register || "spoken", combo = b.combo | 0;
  if (kind === "story") return submitStory(ref, b, combo, t, today);
  if (!["sentence", "lexeme", "letter", "pair"].includes(kind)) throw new LessonError(`unknown item kind '${kind}'`);
  const id = Number(ref.id), skill = ref.skill, type = b.type;
  let grade, reveal = {};
  if (kind === "sentence") {
    const s = idx.sentence.get(id); if (!s) throw new LessonError(`sentence ${id} not found`);
    reveal = {formal: s.formal_farsi, spoken: s.spoken_farsi, vowelized: s.farsi_vowelized, formal_translit: s.formal_transliteration,
      spoken_translit: s.transliteration, english: s.english, register_notes: s.register_notes, ...audioFields(s, reg)};
    if (type === "recognize") grade = gradeChoice(b.choice, s.english);
    else if (type === "ezafe") { grade = gradeEzafe(b.gaps || [], s.ezafe_gaps); reveal.ezafe_gaps = s.ezafe_gaps; reveal.ezafe_words = s.ezafe_words; }
    else if (type === "cloze") {
      const link = s.links.find(l => l.position === Number(ref.position || 0));
      if (!link) throw new LessonError("cloze verb not found");
      grade = gradeAnswer(answerText(b), {formal: link.formal_surface, spoken: link.spoken_surface, register: reg, register_notes: s.register_notes});
    } else grade = gradeAnswer(answerText(b), {formal: s.formal_farsi, spoken: s.spoken_farsi, register: reg, variants: s.variants, register_notes: s.register_notes});
  } else if (kind === "lexeme") {
    const v = idx.verb.get(id); if (!v) throw new LessonError("verb not found");
    const f = conj(v, ref.tense, ref.person, "formal", !!ref.negative), sp = conj(v, ref.tense, ref.person, "spoken", !!ref.negative);
    if (!f || !sp) throw new LessonError("that verb form is not in the course tables");
    grade = gradeAnswer(answerText(b), {formal: f.text, spoken: sp.text, register: reg, register_notes: v.notes});
    reveal = {formal: f.text, spoken: sp.text, formal_translit: f.translit, spoken_translit: sp.translit,
      english: `${C.person_labels[ref.person]}, ${ref.tense}` + (ref.negative ? ", negative" : "") + ` of ${v.english}`, register_notes: v.notes};
  } else if (kind === "letter") {
    const l = idx.letter.get(id); grade = gradeChoice(b.choice, id); reveal = {letter: l ? letterPublic(l) : null};
  } else {
    const p = idx.pair.get(id), target = ref.target || "a";
    grade = gradeChoice(b.choice, target);
    reveal = {word: p["word_" + target], translit: p["translit_" + target], english: p["english_" + target], contrast: p.contrast};
  }
  if (b.choice != null && b.answer == null && (grade.verdict === "typo" || grade.verdict === "spacing"))
    grade = {...grade, verdict: "wrong", correct: false, score: 0.0, feedback: `Not quite. The right form is ${grade.expected}`};

  const uid = idx.uidOf(kind, id), key = mkey(uid, skill);
  const existing = P.mastery[key] || null;
  const before = existing || {half_life_hours: NEW_HALF_LIFE, last_reviewed_at: null, correct_streak: 0, total_misses: 0, total_reviews: 0};
  let wasOverdue = before.last_reviewed_at !== null && recallProbability(before.half_life_hours, before.last_reviewed_at, t) < 0.5;
  let fresh;
  if (b.is_retry && existing) {
    fresh = {...before, p_recall: recallProbability(before.half_life_hours, before.last_reviewed_at, t),
             half_life_before: before.half_life_hours, next_due_at: null};
    wasOverdue = false;
  } else {
    fresh = updateMastery(before, grade.correct, grade.score, t);
    P.mastery[key] = {half_life_hours: fresh.half_life_hours, last_reviewed_at: fresh.last_reviewed_at,
      correct_streak: fresh.correct_streak, total_misses: fresh.total_misses, total_reviews: fresh.total_reviews};
  }
  const quests = ensureQuests(today, P.stats.daily_goal_xp);
  const r = applyRewards(P.stats, quests, {kind: "answer", correct: grade.correct, score: grade.score, verdict: grade.verdict,
    register: reg, was_overdue: wasOverdue}, today, combo, t);
  persist(r, today);
  P.review_log.push({key, at: fmtTs(t), correct: grade.correct ? 1 : 0, verdict: grade.verdict,
    answer: answerText(b) || String(b.choice ?? (b.gaps || "")), ms: b.response_ms ?? null,
    p: fresh.p_recall, h0: fresh.half_life_before, h1: fresh.half_life_hours, xp: r.xp_gained + r.quest_xp});
  save();
  return {grade, reveal, mastery: {half_life_hours: fresh.half_life_hours, next_due_at: fresh.next_due_at,
    scaffold: scaffoldingLevel(fresh), was_overdue: wasOverdue}, reward: rewardPublic(r), stats: dashboardStats(P.stats, today)};
}
function submitStory(ref, b, combo, t, today) {
  const st = idx.story.get(Number(ref.id)); if (!st) throw new LessonError("story not found");
  const natural = b.natural | 0, choices = b.choices | 0;
  if (choices < natural || choices <= 0) throw new LessonError("story result needs choices >= natural >= 0");
  P.story_runs.push({story: st.uid, natural, choices, at: fmtTs(t)});
  const r = applyRewards(P.stats, ensureQuests(today, P.stats.daily_goal_xp), {kind: "story_complete", natural}, today, combo, t);
  persist(r, today); save();
  return {reward: rewardPublic(r), stats: dashboardStats(P.stats, today)};
}
function finishLesson(correct, total) {
  const today = localToday();
  const r = applyRewards(P.stats, ensureQuests(today, P.stats.daily_goal_xp), {kind: "lesson_complete", perfect: total > 0 && correct >= total}, today, 0, now());
  persist(r, today); save();
  return {reward: rewardPublic(r), stats: dashboardStats(P.stats, today)};
}
function persist(r, today) { P.stats = {...P.stats, ...r.stats}; P.quests[today] = r.quests; }
function rewardPublic(r) { const d = {...r}; delete d.stats; return d; }

const SETTINGS = ["sound_effects_enabled", "voice_audio_enabled", "translit_style", "preferred_register", "daily_goal_xp"];
const settingsOf = st => Object.fromEntries(SETTINGS.map(k => [k, st[k]]));
function updateSettings(ch) {
  const allowed = {translit_style: ["finglish", "scholarly"], preferred_register: ["spoken", "formal"]};
  for (let [k, v] of Object.entries(ch || {})) {
    if (v === null || v === undefined) continue;
    if (!SETTINGS.includes(k)) throw new LessonError(`unknown setting ${k}`);
    if (k === "sound_effects_enabled" || k === "voice_audio_enabled") v = v ? 1 : 0;
    else if (k === "daily_goal_xp") { v = parseInt(v, 10); if (!(v >= 10 && v <= 500)) throw new LessonError("daily goal must be between 10 and 500 XP"); }
    else if (!allowed[k].includes(v)) throw new LessonError(`${k} must be one of ${allowed[k].join(", ")}`);
    P.stats[k] = v;
  }
  P.stats.updated_at = fmtTs(now()); save();
  return settingsOf(P.stats);
}
function dashboardStats(st, today) {
  const level = st.level | 0 || 1, floor = xpForLevel(level), ceil = xpForLevel(level + 1), ss = streakStatus(st, today);
  return {xp: st.xp, level, level_floor_xp: floor, level_next_xp: ceil, level_progress: pyRound((st.xp - floor) / (ceil - floor), 3),
    current_streak: ss.display_streak, longest_streak: st.longest_streak, streak_status: ss.status, streak_freezes: st.streak_freezes,
    daily_goal_xp: st.daily_goal_xp, daily_xp_earned: st.last_active_date === today ? st.daily_xp_earned : 0,
    best_combo: st.best_combo, ...settingsOf(st)};
}
function dashboard() {
  const today = localToday(), rows = masteryRows(now());
  const quests = ensureQuests(today, P.stats.daily_goal_xp); save();
  const real = C.sentences.reduce((n, s) => n + hasReal(s.formal_audio_path) + hasReal(s.spoken_audio_path), 0);
  return {stats: dashboardStats(P.stats, today), sound_effects_enabled: !!P.stats.sound_effects_enabled,
    voice_audio_enabled: !!P.stats.voice_audio_enabled, quests,
    overdue_count: rows.filter(r => r.p < 0.5).length, due_soon_count: rows.filter(r => r.p >= 0.5 && r.p < 0.7).length,
    learned_count: new Set(rows.map(r => r.kind + ":" + r.item_id)).size, units: unitProgress(),
    audio: {clips: real, lines: C.sentences.length * 2}, today};
}

/* ================================================================ routes (app.py) */
async function LocalAPI(path, body) {
  await ready();
  const u = new URL(path, location.href), q = Object.fromEntries(u.searchParams);
  try {
    switch (u.pathname.replace(/^.*\/api\//, "/api/")) {
      case "/api/dashboard": return dashboard();
      case "/api/lesson": return buildLesson({unit: q.unit || null, size: q.size ? Number(q.size) : 12, register: q.register || null, mode: q.mode || "mixed"});
      case "/api/submit": return submit(body || {});
      case "/api/finish": return finishLesson((body || {}).correct | 0, (body || {}).total | 0);
      case "/api/settings/audio": { const s = updateSettings(body); return {sound_effects_enabled: !!s.sound_effects_enabled, voice_audio_enabled: !!s.voice_audio_enabled}; }
      case "/api/settings": return updateSettings(body);
    }
  } catch (e) {
    if (e instanceof LessonError) throw new Error(e.message);
    console.error(e); throw new Error("Something went wrong: " + e.message);
  }
  throw new Error("Unknown route " + u.pathname);
}

/* ================================================================ backup */
const Backup = {
  export() { return JSON.stringify({app: "kaftar", exported_at: fmtTs(now()), progress: P}, null, 1); },
  import(textIn) {
    const d = JSON.parse(textIn), p = d && d.progress;
    if (!d || d.app !== "kaftar" || !p || !p.stats || !p.mastery) throw new Error("That file isn't a Kaftar backup.");
    P = {...freshProgress(), ...p}; save();
    return {items: Object.keys(P.mastery).length, xp: P.stats.xp};
  },
  summary() { return {items: Object.keys(P.mastery).length, xp: P.stats.xp, streak: P.stats.current_streak}; },
};

window.LocalAPI = LocalAPI;
window.KaftarEngine = {ready, Backup,
  // for tests/parity
  normalize, normalizeFarsi, gradeAnswer, gradeChoice, gradeEzafe, wordDiff, levenshtein, recallProbability,
  updateMastery, scaffoldingLevel, applyRewards, generateDailyQuests, streakStatus, levelForXp, xpForLevel, pyRound,
  _state: () => P, _content: () => C};
})();
