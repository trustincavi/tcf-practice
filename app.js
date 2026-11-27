(() => {
  "use strict";
  const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
  const KEY_SESSION = "tcfPractice.session.v1";
  const KEY_PREFS = "tcfPractice.prefs.v3"; // v3: per skill/level/test selection
  const KEY_PREFS_OLD = "tcfPractice.prefs.v2";
  const $ = (id) => document.getElementById(id);

  // data-co.js and data-ce.js each push their questions into window.TCF_ITEMS.
  const ITEMS = window.TCF_ITEMS || [];
  const skillsLoaded = new Set(ITEMS.map((it) => it.skill));
  if (!skillsLoaded.has("CO") || !skillsLoaded.has("CE")) {
    $("loading").textContent = "data-co.js / data-ce.js not found or incomplete — run ./practice/build.sh in Git Bash first.";
    return;
  }
  const BY_ID = new Map(ITEMS.map((it) => [it.id, it]));
  // Selection is per (skill, level, test). AVAIL[skill][level] = tests that exist there.
  const SKILLS = ["CO", "CE"];
  const selKey = (s, l, t) => `${s}|${l}|${t}`;
  const AVAIL = {}, QCOUNT = new Map();
  for (const it of ITEMS) {
    ((AVAIL[it.skill] = AVAIL[it.skill] || {})[it.level] = AVAIL[it.skill][it.level] || new Set()).add(it.test);
    const k = selKey(it.skill, it.level, it.test);
    QCOUNT.set(k, (QCOUNT.get(k) || 0) + 1);
  }
  for (const s in AVAIL) for (const l in AVAIL[s]) AVAIL[s][l] = [...AVAIL[s][l]].sort((a, b) => a - b);
  const ALL_KEYS = [...QCOUNT.keys()];
  const keysOf = (s, l) => ALL_KEYS.filter((k) => k.startsWith(l ? `${s}|${l}|` : `${s}|`));

  // ---------- storage (never trusted to exist) ----------
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  // ---------- practice history (this browser only) ----------
  // hist:  newest first, [{start, end, retry, scope, n, done, ok, elapsed, finished, wrong: [ids]}]
  // stats: {id: [seen, wrong, lastTime, lastOk(1/0)]}
  const KEY_HIST = "tcfPractice.history.v1";
  const KEY_STATS = "tcfPractice.stats.v1";
  let hist = store.get(KEY_HIST);
  if (!Array.isArray(hist)) hist = [];
  let stats = store.get(KEY_STATS);
  if (!stats || typeof stats !== "object") stats = {};
  const saveHist = () => store.set(KEY_HIST, hist);
  const saveStats = () => store.set(KEY_STATS, stats);
  // Weak = wrong last time, or wrong in at least 1/3 of attempts.
  const isWeak = (id) => {
    const s = stats[id];
    return !!s && s[1] > 0 && (s[3] === 0 || s[1] / s[0] >= 1 / 3);
  };

  // ---------- display toggles ----------
  const TOGGLES = [
    ["showQuestion", "Show question"],
    ["showText", "Show transcript / reading text (after answering)"],
    ["showNotes", "Show study notes (after answering)"],
    ["shuffleChoices", "Shuffle answer positions"],
    ["fastNext", "Fast Next (auto-next 1s after a correct answer)"],
  ];
  // Carry over display/order settings from v2 prefs; selection and the new defaults start fresh.
  const old = store.get(KEY_PREFS_OLD) || {};
  const carried = {};
  for (const k of ["showQuestion", "showText", "showNotes", "order", "limit", "includeIncomplete"])
    if (k in old) carried[k] = old[k];
  const prefs = Object.assign(
    { showQuestion: false, showText: false, showNotes: false, shuffleChoices: true, fastNext: true,
      order: "level", randomLevel: false, randomTest: false, sel: ALL_KEYS.slice(), limit: "", includeIncomplete: false },
    store.get(KEY_PREFS) || carried
  );
  // Old "random" setting: all -> Fully mixed, group -> "Random within" box of the chosen order.
  if (prefs.random === "all") prefs.order = "mixed";
  if (prefs.random === "group") prefs[prefs.order === "test" ? "randomTest" : "randomLevel"] = true;
  delete prefs.random;
  if (!["level", "test", "mixed"].includes(prefs.order)) prefs.order = "level";
  const sel = new Set((Array.isArray(prefs.sel) ? prefs.sel : []).filter((k) => QCOUNT.has(k)));
  const savePrefs = () => { prefs.sel = [...sel]; store.set(KEY_PREFS, prefs); };

  function renderToggles() {
    document.querySelectorAll("[data-toggles]").forEach((box) => {
      box.innerHTML = "";
      for (const [key, label] of TOGGLES) {
        const l = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!prefs[key];
        cb.addEventListener("change", () => {
          prefs[key] = cb.checked;
          savePrefs();
          renderToggles();
          if (!$("quiz").hidden) renderQuestion();
        });
        l.append(cb, " " + label);
        box.append(l);
      }
    });
  }

  // ---------- helpers ----------
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const fmtTime = (ms) => {
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, "0"), mm = String(m).padStart(2, "0");
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0) + "%";
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") e.className = v;
      else if (k === "html") e.innerHTML = v;
      else e.setAttribute(k, v);
    }
    for (const k of kids) e.append(k);
    return e;
  };
  const meta = (it) => `${it.skill} · ${it.level} · Test ${it.test} · Q${it.q}`;
  const choiceText = (it, key) => (it.choices.find((c) => c.key === key) || {}).text || "—";

  function show(section) {
    for (const s of ["setup", "quiz", "summary", "loading"]) $(s).hidden = s !== section;
    window.scrollTo(0, 0);
  }

  // ---------- setup screen ----------
  // Tree: Skill (Select all / Clear all / test range) → Level (tri-state box, "Tests" panel) → Test boxes.
  const refs = { skill: {}, level: {}, test: {} };
  const setKeys = (keys, on) => {
    for (const k of keys) on ? sel.add(k) : sel.delete(k);
    readSetup();
  };
  const parseRange = (txt) => {
    const want = new Set();
    for (const part of txt.split(/[,;\s]+/)) {
      const m = part.match(/^(\d+)(?:-(\d+))?$/);
      if (!m) continue;
      let a = +m[1], b = m[2] ? +m[2] : a;
      if (a > b) [a, b] = [b, a];
      for (let t = a; t <= b; t++) want.add(t);
    }
    return want;
  };
  // Range box: keep exactly the listed tests (in this skill, or in this level only).
  function rangeBox(sk, lv) {
    const inp = el("input", { type: "text", placeholder: "tests, e.g. 40-44, 3, 7", class: "range" });
    const apply = () => {
      const want = parseRange(inp.value);
      if (!want.size) return;
      for (const k of keysOf(sk, lv)) want.has(+k.split("|")[2]) ? sel.add(k) : sel.delete(k);
      readSetup();
    };
    const b = el("button", {}, "Apply");
    b.addEventListener("click", apply);
    inp.addEventListener("keydown", (e) => e.key === "Enter" && apply());
    return [inp, b];
  }
  const btn = (label, fn) => {
    const b = el("button", {}, label);
    b.addEventListener("click", fn);
    return b;
  };

  function buildTree() {
    const root = $("tree");
    root.innerHTML = "";
    for (const sk of SKILLS) {
      const box = el("div", { class: "skill" });
      const count = el("span", { class: "muted small" });
      refs.skill[sk] = { count };
      box.append(el("div", { class: "row skill-head" },
        el("b", { class: "skill-name" }, sk),
        btn("Select all", () => setKeys(keysOf(sk), true)),
        btn("Clear all", () => setKeys(keysOf(sk), false)),
        count));
      box.append(el("div", { class: "row" }, ...rangeBox(sk, null)));
      for (const lv of LEVELS) {
        const tests = (AVAIL[sk] || {})[lv];
        if (!tests) continue;
        const cb = el("input", { type: "checkbox" });
        cb.addEventListener("change", () => setKeys(keysOf(sk, lv), cb.checked));
        const lcount = el("span", { class: "muted small" });
        const panel = el("div", { class: "panel" });
        panel.hidden = true;
        const toggle = btn("Tests ▾", () => {
          panel.hidden = !panel.hidden;
          toggle.textContent = panel.hidden ? "Tests ▾" : "Tests ▴";
        });
        toggle.classList.add("link");
        refs.level[sk + lv] = { cb, count: lcount };
        box.append(el("div", { class: "row lvl" }, el("label", { class: "lvl-label" }, cb, " " + lv), lcount, toggle));
        panel.append(el("div", { class: "row" }, ...rangeBox(sk, lv),
          btn("All", () => setKeys(keysOf(sk, lv), true)),
          btn("None", () => setKeys(keysOf(sk, lv), false))));
        const grid = el("div", { class: "grid" });
        for (const t of tests) {
          const k = selKey(sk, lv, t);
          const tcb = el("input", { type: "checkbox" });
          tcb.addEventListener("change", () => setKeys([k], tcb.checked));
          refs.test[k] = tcb;
          grid.append(el("label", {}, tcb, " " + t));
        }
        panel.append(grid);
        box.append(panel);
      }
      root.append(box);
    }
  }

  function syncTree() {
    for (const [k, cb] of Object.entries(refs.test)) cb.checked = sel.has(k);
    for (const sk of SKILLS) {
      let q = 0;
      for (const lv of LEVELS) {
        const r = refs.level[sk + lv];
        if (!r) continue;
        const keys = keysOf(sk, lv), on = keys.filter((k) => sel.has(k));
        r.cb.checked = on.length === keys.length;
        r.cb.indeterminate = on.length > 0 && on.length < keys.length;
        const lq = on.reduce((a, k) => a + QCOUNT.get(k), 0);
        q += lq;
        r.count.textContent = `${on.length}/${keys.length} tests · ${lq} q`;
      }
      refs.skill[sk].count.textContent = `${q} questions selected`;
    }
  }

  function buildSetup() {
    buildTree();
    document.querySelectorAll('input[name="order"]').forEach((r) => (r.checked = r.value === prefs.order));
    $("randomLevel").checked = prefs.randomLevel;
    $("randomTest").checked = prefs.randomTest;
    $("limit").value = prefs.limit;
    $("includeIncomplete").checked = prefs.includeIncomplete;
    const nInc = ITEMS.filter((it) => it.incomplete).length;
    $("incompleteCount").textContent = nInc;
    $("incompleteRow").hidden = nInc === 0; // only relevant when the data has such questions
    document.querySelectorAll('#setup input[type="radio"], #randomLevel, #randomTest, #limit, #includeIncomplete')
      .forEach((i) => i.addEventListener("change", readSetup));
    readSetup();
  }

  function readSetup() {
    prefs.order = document.querySelector('input[name="order"]:checked').value;
    prefs.randomLevel = $("randomLevel").checked;
    prefs.randomTest = $("randomTest").checked;
    $("randomLevel").disabled = prefs.order !== "level";
    $("randomTest").disabled = prefs.order !== "test";
    syncTree();
    prefs.limit = $("limit").value;
    prefs.includeIncomplete = $("includeIncomplete").checked;
    savePrefs();
    const n = selectItems().length;
    $("matchCount").textContent = n;
    $("startBtn").disabled = n === 0;
    renderHistory(); // weak count can depend on the selection
  }

  // A question is in when its (skill, level, test) box is ticked. Nothing ticked = no questions.
  function filtered() {
    return ITEMS.filter((it) =>
      sel.has(selKey(it.skill, it.level, it.test)) && (prefs.includeIncomplete || !it.incomplete));
  }

  // Order:
  //   level / test -> fixed order; "Random within" shuffles inside each level / test block
  //   mixed        -> shuffle everything
  function orderList(items) {
    if (prefs.order === "mixed") return shuffle(items);
    const skillRank = (s) => (s === "CO" ? 0 : 1);
    const byLevel = prefs.order === "level";
    const groupKey = (it) => (byLevel ? LEVELS.indexOf(it.level) : it.test);
    const list = items.slice().sort((a, b) =>
      groupKey(a) - groupKey(b) ||
      (byLevel ? a.test - b.test : 0) ||
      skillRank(a.skill) - skillRank(b.skill) || a.q - b.q);
    if (!(byLevel ? prefs.randomLevel : prefs.randomTest)) return list;
    const out = [];
    for (let i = 0; i < list.length; ) {
      let j = i;
      while (j < list.length && groupKey(list[j]) === groupKey(list[i])) j++;
      out.push(...shuffle(list.slice(i, j)));
      i = j;
    }
    return out;
  }

  function selectItems() {
    let list = orderList(filtered());
    const n = parseInt(prefs.limit, 10);
    if (n > 0) list = list.slice(0, n);
    return list;
  }

  // ---------- session ----------
  let S = null; // {ids, perms, answers, cur, elapsed, finished, label}
  let tick = null, runningSince = null, jumpTimer = null, paused = false;
  const allAnswered = () => Object.keys(S.answers).length === S.ids.length;

  // Pause: clock stops and answers are locked (navigation still works).
  function togglePause() {
    if (!S || $("quiz").hidden) return;
    if (paused) {
      paused = false;
      if (!allAnswered()) startTimer();
    } else {
      if (allAnswered()) return;
      paused = true;
      clearTimeout(jumpTimer);
      stopTimer();
      $("timer").textContent = fmtTime(S.elapsed);
      saveSession();
    }
    renderQuestion();
  }

  function newSession(ids, label) {
    archiveSession(); // keep the previous session in history before replacing it
    S = {
      started: Date.now(),
      ids,
      perms: ids.map((id) => shuffle(BY_ID.get(id).choices.map((c) => c.key))),
      answers: {},
      cur: 0,
      elapsed: 0,
      finished: false,
      label,
    };
    saveSession();
    startQuiz();
  }
  const saveSession = () => S && store.set(KEY_SESSION, Object.assign({}, S, { elapsed: elapsedNow() }));

  // "CO B2,C1 · T20-24,31 | CE C1 · T5"
  const ranges = (nums) => {
    const a = [...new Set(nums)].sort((x, y) => x - y), out = [];
    for (let i = 0; i < a.length; ) {
      let j = i;
      while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++;
      out.push(i === j ? `${a[i]}` : `${a[i]}-${a[j]}`);
      i = j + 1;
    }
    return out.join(",");
  };
  function describe(ids) {
    const g = {};
    for (const id of ids) {
      const it = BY_ID.get(id);
      if (!it) continue;
      const x = (g[it.skill] = g[it.skill] || { lv: new Set(), t: [] });
      x.lv.add(it.level);
      x.t.push(it.test);
    }
    return SKILLS.filter((s) => g[s])
      .map((s) => `${s} ${LEVELS.filter((l) => g[s].lv.has(l)).join(",")} · T${ranges(g[s].t)}`).join(" | ");
  }

  // Save the current session into the history (once). Sessions with no answer are not kept.
  function archiveSession() {
    if (!S || S.archived) return;
    const idx = Object.keys(S.answers);
    if (!idx.length) return;
    const wrong = [];
    let ok = 0;
    for (const i of idx) {
      const id = S.ids[i];
      if (S.answers[i] === BY_ID.get(id).answer) ok++;
      else wrong.push(id);
    }
    hist.unshift({
      start: S.started || Date.now(), end: Date.now(), retry: S.label === "retry",
      scope: describe(S.ids), n: S.ids.length, done: idx.length, ok,
      elapsed: elapsedNow(), finished: !!S.finished, wrong,
    });
    if (hist.length > 500) hist.length = 500;
    S.archived = true;
    saveHist();
    saveSession();
  }

  function elapsedNow() {
    return S.elapsed + (runningSince ? Date.now() - runningSince : 0);
  }
  function startTimer() {
    if (runningSince) return;
    runningSince = Date.now();
    tick = setInterval(() => {
      $("timer").textContent = fmtTime(elapsedNow());
    }, 500);
    $("timer").textContent = fmtTime(elapsedNow());
  }
  function stopTimer() {
    if (runningSince) S.elapsed += Date.now() - runningSince;
    runningSince = null;
    clearInterval(tick);
  }

  function startQuiz() {
    paused = false;
    show("quiz");
    if (Object.keys(S.answers).length < S.ids.length) startTimer();
    else $("timer").textContent = fmtTime(S.elapsed);
    renderQuestion();
  }

  function renderQuestion() {
    const it = BY_ID.get(S.ids[S.cur]);
    const picked = S.answers[S.cur];
    const answered = picked !== undefined;
    const done = Object.keys(S.answers).length;
    const correct = Object.entries(S.answers).filter(([i, k]) => BY_ID.get(S.ids[i]).answer === k).length;

    $("qMeta").textContent = meta(it);
    $("qProgress").textContent = `Question ${S.cur + 1}/${S.ids.length}`;
    const qs = stats[it.id];
    $("qStat").textContent = qs ? `seen ${qs[0]}× · wrong ${qs[1]}×` : "new";
    $("qScore").textContent = `Correct ${correct}/${done}`;

    const qBox = $("qQuestion");
    qBox.hidden = !prefs.showQuestion || !it.question;
    qBox.textContent = it.question;

    // Incomplete questions: options live only in the transcript, so keep A–D order and letters.
    const shuffled = prefs.shuffleChoices && !it.incomplete;
    const order = shuffled ? S.perms[S.cur] : it.choices.map((c) => c.key);
    const ol = $("qChoices");
    ol.innerHTML = "";
    order.forEach((key, i) => {
      const b = el("button", {},
        el("span", { class: "k" }, shuffled ? String(i + 1) : key),
        el("span", {}, choiceText(it, key)));
      b.disabled = paused;
      if (answered) {
        if (key === it.answer) b.classList.add("ok");
        else if (key === picked) b.classList.add("bad");
      }
      b.addEventListener("click", () => choose(key));
      ol.append(el("li", {}, b));
    });

    const wrong = answered && picked !== it.answer;
    const fb = $("qFeedback");
    // The feedback line always keeps its height, so the buttons below never move.
    fb.hidden = false;
    if (answered) {
      fb.className = "feedback " + (wrong ? "bad" : "ok");
      fb.textContent = wrong ? "✗ Wrong" : "✓ Correct";
    } else if (paused) {
      fb.className = "feedback muted";
      fb.textContent = "⏸ Paused — Resume to answer";
    } else {
      fb.className = "feedback";
      fb.textContent = "";
    }
    $("pauseBtn").textContent = paused ? "▶ Resume" : "⏸ Pause";
    $("pauseBtn").classList.toggle("primary", paused);
    $("pauseBtn").disabled = !paused && allAnswered();
    $("timer").classList.toggle("muted", paused);

    // A wrong answer always reveals the transcript and study notes.
    const tBox = $("qText");
    tBox.hidden = !((it.incomplete || (answered && (prefs.showText || wrong))) && (it.text || it.image));
    tBox.innerHTML = "";
    if (!tBox.hidden) {
      tBox.append(el("div", { class: "label" }, it.incomplete
        ? "Transcript — some options are missing above; read them here"
        : it.skill === "CO" ? "Transcript" : "Reading text"));
      if (it.image) tBox.append(el("img", { src: it.image, alt: "", loading: "lazy" }));
      if (it.text) tBox.append(el("div", {}, it.text));
    }
    const nBox = $("qNotes");
    nBox.hidden = !(answered && (prefs.showNotes || wrong));
    nBox.innerHTML = it.notes
      ? `<div class="label">Study notes</div>${it.notes}`
      : `<div class="label">Study notes</div><p class="muted">No study notes for this question.</p>`;

    $("prevBtn").disabled = S.cur === 0;
    const last = S.cur === S.ids.length - 1;
    $("nextBtn").textContent = last ? "See results" : "Next →";
  }

  function choose(key) {
    if (paused || S.answers[S.cur] !== undefined) return; // first click counts
    S.answers[S.cur] = key;
    const it = BY_ID.get(S.ids[S.cur]);
    const st = stats[it.id] || [0, 0, 0, 1];
    st[0]++;
    if (key !== it.answer) st[1]++;
    st[2] = Date.now();
    st[3] = key === it.answer ? 1 : 0;
    stats[it.id] = st;
    saveStats();
    saveSession();
    renderQuestion();
    if (prefs.fastNext && key === it.answer && S.cur < S.ids.length - 1) {
      const from = S.cur;
      clearTimeout(jumpTimer);
      jumpTimer = setTimeout(() => {
        if (S && S.cur === from && !$("quiz").hidden) go(1);
      }, 1000);
    }
    if (Object.keys(S.answers).length === S.ids.length) {
      stopTimer(); // all answered -> freeze the clock
      $("timer").textContent = fmtTime(S.elapsed);
      saveSession();
    }
  }

  function go(delta) {
    clearTimeout(jumpTimer);
    const n = S.cur + delta;
    if (n < 0) return;
    if (n >= S.ids.length) return finish();
    S.cur = n;
    saveSession();
    renderQuestion();
    window.scrollTo(0, 0);
  }

  // ---------- summary ----------
  function finish() {
    paused = false;
    stopTimer();
    S.finished = true;
    archiveSession();
    saveSession();
    renderSummary();
    show("summary");
  }

  function renderSummary() {
    const rows = S.ids.map((id, i) => {
      const it = BY_ID.get(id);
      const picked = S.answers[i];
      return { it, i, picked, ok: picked === it.answer, done: picked !== undefined };
    });
    const total = rows.length, done = rows.filter((r) => r.done).length, ok = rows.filter((r) => r.ok).length;
    const avg = done ? fmtTime(S.elapsed / done) : "—";
    $("sumHead").innerHTML =
      `<div><b>${ok}/${total}</b> correct (${pct(ok, total)}) · answered ${done}/${total}` +
      (done ? ` · accuracy on answered: ${pct(ok, done)}` : "") + `</div>` +
      `<div>⏱ Total time: <b>${fmtTime(S.elapsed)}</b> · average ${avg} per question</div>`;

    // skill x level table
    const skills = ["CO", "CE"].filter((s) => rows.some((r) => r.it.skill === s));
    const agg = (filter) => {
      const rs = rows.filter(filter);
      return { ok: rs.filter((r) => r.ok).length, n: rs.length };
    };
    const cell = ({ ok, n }) => (n ? `${ok}/${n} <span class="muted">(${pct(ok, n)})</span>` : "");
    let h = `<table><tr><th>Level</th>${skills.map((s) => `<th class="num">${s}</th>`).join("")}` +
      (skills.length > 1 ? `<th class="num">Total</th>` : "") + `</tr>`;
    for (const lv of LEVELS) {
      const t = agg((r) => r.it.level === lv);
      if (!t.n) continue;
      h += `<tr><td>${lv}</td>${skills.map((s) => `<td class="num">${cell(agg((r) => r.it.level === lv && r.it.skill === s))}</td>`).join("")}` +
        (skills.length > 1 ? `<td class="num">${cell(t)}</td>` : "") + `</tr>`;
    }
    $("sumLevel").innerHTML = h + `</table>`;

    // per test table
    const tests = [...new Set(rows.map((r) => r.it.test))].sort((a, b) => a - b);
    h = `<table><tr><th>Test</th>${skills.map((s) => `<th class="num">${s}</th>`).join("")}` +
      (skills.length > 1 ? `<th class="num">Total</th>` : "") + `</tr>`;
    for (const t of tests) {
      h += `<tr><td>${t}</td>${skills.map((s) => `<td class="num">${cell(agg((r) => r.it.test === t && r.it.skill === s))}</td>`).join("")}` +
        (skills.length > 1 ? `<td class="num">${cell(agg((r) => r.it.test === t))}</td>` : "") + `</tr>`;
    }
    $("sumTest").innerHTML = h + `</table>`;

    // wrong + unanswered list
    const wrong = rows.filter((r) => !r.ok);
    $("retryWrong").disabled = !wrong.length;
    const box = $("sumWrong");
    box.innerHTML = wrong.length ? "" : `<p class="muted">No wrong answers 🎉</p>`;
    for (const r of wrong) {
      const d = el("div", { class: "card wrong-item" });
      d.append(el("div", { class: "tag" }, meta(r.it) + (r.done ? "" : " — unanswered")));
      if (r.it.question) d.append(el("div", { class: "muted" }, r.it.question));
      if (r.done) d.append(el("div", { class: "bad" }, "✗ " + choiceText(r.it, r.picked)));
      d.append(el("div", { class: "ok" }, "✓ " + choiceText(r.it, r.it.answer)));
      if (r.it.notes || r.it.text) {
        const det = el("details");
        det.append(el("summary", {}, "Show transcript / study notes"));
        if (r.it.text) det.append(el("p", {}, r.it.text));
        if (r.it.notes) det.append(el("div", { class: "notes", html: r.it.notes }));
        d.append(det);
      }
      box.append(d);
    }
  }

  // ---------- wiring ----------
  function wire() {
    $("startBtn").addEventListener("click", () => {
      const list = selectItems();
      if (!list.length) return; // Start is disabled when nothing matches
      newSession(list.map((it) => it.id), null);
    });
    $("prevBtn").addEventListener("click", () => go(-1));
    $("nextBtn").addEventListener("click", () => go(1));
    $("pauseBtn").addEventListener("click", togglePause);
    // In-page confirmation (confirm() dialogs are blocked when hosted on claude.ai).
    let endArmed = null;
    const disarmEnd = () => {
      clearTimeout(endArmed);
      endArmed = null;
      $("endBtn").textContent = "Finish";
      $("endBtn").classList.remove("confirming");
    };
    $("endBtn").addEventListener("click", () => {
      const left = S.ids.length - Object.keys(S.answers).length;
      if (!left || endArmed) {
        disarmEnd();
        return finish();
      }
      $("endBtn").textContent = `${left} unanswered. Tap again to finish`;
      $("endBtn").classList.add("confirming");
      endArmed = setTimeout(disarmEnd, 4000);
    });
    $("retryWrong").addEventListener("click", () => {
      const ids = S.ids.filter((id, i) => S.answers[i] !== BY_ID.get(id).answer);
      newSession(orderList(ids.map((id) => BY_ID.get(id))).map((it) => it.id), "retry");
    });
    $("retryAll").addEventListener("click", () =>
      newSession(orderList(S.ids.map((id) => BY_ID.get(id))).map((it) => it.id), "retry"));
    $("backSetup").addEventListener("click", () => {
      archiveSession();
      store.del(KEY_SESSION);
      S = null;
      initSetup();
    });
    $("resumeBtn").addEventListener("click", () => (S.finished ? (renderSummary(), show("summary")) : startQuiz()));
    $("discardBtn").addEventListener("click", () => {
      archiveSession(); // answers already given still count in history
      store.del(KEY_SESSION);
      S = null;
      $("resumeBox").hidden = true;
      renderHistory();
    });
    wireHistory();

    document.addEventListener("keydown", (e) => {
      if ($("quiz").hidden || e.target.tagName === "INPUT" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-4]$/.test(e.key)) {
        const btns = $("qChoices").querySelectorAll("button");
        const b = btns[+e.key - 1];
        if (b) b.click();
      } else if (e.key === "Enter" || e.key === "ArrowRight") {
        e.preventDefault();
        go(1);
      } else if (e.key === "ArrowLeft") {
        go(-1);
      } else if (e.key === "p" || e.key === "P") {
        togglePause();
      }
    });
    window.addEventListener("beforeunload", saveSession);
  }

  function initSetup() {
    buildSetup();
    const saved = store.get(KEY_SESSION);
    if (saved && Array.isArray(saved.ids) && saved.ids.every((id) => BY_ID.has(id))) {
      S = saved;
      const done = Object.keys(S.answers).length;
      $("resumeInfo").textContent =
        `${done}/${S.ids.length} answered, ${fmtTime(S.elapsed)}` + (S.finished ? " (finished)" : "");
      $("resumeBox").hidden = false;
    } else {
      $("resumeBox").hidden = true;
    }
    renderHistory();
    show("setup");
  }

  // ---------- history panel ----------
  const fmtDate = (t) => {
    const d = new Date(t), p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  let histShowAll = false;

  function weakIds() {
    return ITEMS.filter((it) => isWeak(it.id) &&
      (!$("weakInSel").checked || sel.has(selKey(it.skill, it.level, it.test))));
  }

  function renderHistory() {
    const answered = hist.reduce((a, h) => a + h.done, 0), ok = hist.reduce((a, h) => a + h.ok, 0);
    const practiced = Object.keys(stats).filter((id) => BY_ID.has(id));
    $("histSummary").textContent = hist.length ? `· ${hist.length} session${hist.length === 1 ? "" : "s"}` : "· empty";
    $("histStats").innerHTML = hist.length || practiced.length
      ? `<b>${answered}</b> answers in <b>${hist.length}</b> session${hist.length === 1 ? "" : "s"} · accuracy <b>${pct(ok, answered)}</b> · ` +
        `<b>${practiced.length}</b> different questions practiced (of ${ITEMS.length}) · ` +
        `<b>${practiced.filter((id) => stats[id][1] > 0).length}</b> ever answered wrong`
      : `<span class="muted">No practice recorded yet in this browser.</span>`;
    const weak = weakIds().length;
    $("weakCount").textContent = weak;
    $("weakBtn").disabled = !weak;

    const rows = histShowAll ? hist : hist.slice(0, 20);
    let h = rows.length
      ? `<table><tr><th>Date</th><th>Questions</th><th class="num">Score</th><th class="num">Time</th><th></th></tr>`
      : "";
    rows.forEach((s, i) => {
      const tag = (s.retry ? ` <span class="muted">(retry)</span>` : "") + (s.finished ? "" : ` <span class="muted">(unfinished)</span>`);
      const nWrong = s.wrong.filter((id) => BY_ID.has(id)).length;
      h += `<tr><td>${fmtDate(s.start)}</td><td>${s.scope}${tag}</td>` +
        `<td class="num">${s.ok}/${s.done} <span class="muted">(${pct(s.ok, s.done)})</span>` +
        (s.done < s.n ? `<div class="muted small">of ${s.n}</div>` : "") + `</td>` +
        `<td class="num">${fmtTime(s.elapsed)}</td>` +
        `<td><button data-hretry="${i}" ${nWrong ? "" : "disabled"}>Retry wrong (${nWrong})</button></td></tr>`;
    });
    $("histList").innerHTML = rows.length ? h + `</table>` : "";
    $("histMore").hidden = hist.length <= 20;
    $("histMore").textContent = histShowAll ? "Show last 20 only" : `Show all ${hist.length}`;
  }

  function wireHistory() {
    $("weakInSel").addEventListener("change", renderHistory);
    $("weakBtn").addEventListener("click", () => {
      let list = orderList(weakIds());
      const n = parseInt(prefs.limit, 10);
      if (n > 0) list = list.slice(0, n);
      if (list.length) newSession(list.map((it) => it.id), "retry");
    });
    $("histList").addEventListener("click", (e) => {
      const b = e.target.closest("[data-hretry]");
      if (!b) return;
      const ids = hist[+b.dataset.hretry].wrong.filter((id) => BY_ID.has(id));
      if (ids.length) newSession(orderList(ids.map((id) => BY_ID.get(id))).map((it) => it.id), "retry");
    });
    $("histMore").addEventListener("click", () => {
      histShowAll = !histShowAll;
      renderHistory();
    });
    const msg = (t) => ($("histMsg").textContent = t);

    $("exportBtn").addEventListener("click", () => {
      const data = JSON.stringify({ app: "tcf-practice", version: 1, exported: Date.now(), history: hist, stats });
      const a = el("a", { href: URL.createObjectURL(new Blob([data], { type: "application/json" })),
        download: `tcf-practice-history-${fmtDate(Date.now()).slice(0, 10)}.json` });
      document.body.append(a);
      a.click();
      a.remove();
      msg("Exported. Import that file on another device to merge.");
    });
    $("importBtn").addEventListener("click", () => $("importFile").click());
    $("importFile").addEventListener("change", async () => {
      const f = $("importFile").files[0];
      $("importFile").value = "";
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!Array.isArray(data.history) || typeof data.stats !== "object") throw new Error("not a history file");
        // Merge: sessions by start time; per question keep the record with more attempts.
        const seen = new Set(hist.map((h) => `${h.start}|${h.end}`));
        let added = 0;
        for (const h of data.history) {
          if (!h || seen.has(`${h.start}|${h.end}`)) continue;
          hist.push(h);
          added++;
        }
        hist.sort((a, b) => b.start - a.start);
        for (const [id, s] of Object.entries(data.stats)) {
          const cur = stats[id];
          if (!Array.isArray(s)) continue;
          if (!cur || s[0] > cur[0] || (s[0] === cur[0] && s[2] > cur[2])) stats[id] = s;
        }
        saveHist();
        saveStats();
        renderHistory();
        msg(`Imported: ${added} new sessions merged.`);
      } catch (err) {
        msg("Import failed: " + err.message);
      }
    });
    // Two-tap confirm (no confirm() dialogs).
    let armed = null;
    $("clearHist").addEventListener("click", () => {
      if (!armed) {
        $("clearHist").textContent = "Tap again to delete all history";
        $("clearHist").classList.add("confirming");
        armed = setTimeout(() => {
          armed = null;
          $("clearHist").textContent = "Clear history";
          $("clearHist").classList.remove("confirming");
        }, 4000);
        return;
      }
      clearTimeout(armed);
      armed = null;
      hist = [];
      stats = {};
      saveHist();
      saveStats();
      $("clearHist").textContent = "Clear history";
      $("clearHist").classList.remove("confirming");
      renderHistory();
      msg("History cleared.");
    });
  }

  renderToggles();
  wire();
  initSetup();
})();
