/* LC Ledger — app logic. Data in window.LC_DATA, progress in localStorage. */
(function () {
  "use strict";

  var DATA = window.LC_DATA;
  var COMPANIES = DATA.companies;
  var PROBLEMS = DATA.problems;
  var STORE_KEY = "lc-ledger-v1";
  var THEME_KEY = "lc-ledger-theme";
  var PAGE = 200;

  var DIFF_NAME = ["Easy", "Medium", "Hard"];
  var TF_NAME = ["30d", "3mo", "6mo", "6mo+", ""];

  /* progress: { slug: { done:0|1, r:0-5, how:""|"self"|"peek", at:ms } }
     Lives on the server per account; loaded after login. STORE_KEY is only
     read once to migrate progress from the old localStorage-only version. */
  var progress = {};

  var state = {
    view: "problems",
    company: -1, // -1 = all
    q: "",
    companyQ: "",
    diffs: {},   // {0:true,...}
    statuses: {},// {done,todo,self,peeked}
    tf: 4,
    topic: "",
    sort: "freq",
    shown: PAGE
  };

  /* ---------- derived indexes ---------- */
  var companyTotals = new Array(COMPANIES.length).fill(0);
  var companyDone = new Array(COMPANIES.length).fill(0);
  var topicSet = {};
  PROBLEMS.forEach(function (p) {
    for (var ci in p.c) companyTotals[+ci]++;
    p.p.forEach(function (t) { topicSet[t] = 1; });
    p._nc = Object.keys(p.c).length;
    p._q = (p.t + " " + p.p.join(" ")).toLowerCase();
  });
  recountCompanyDone();

  function recountCompanyDone() {
    companyDone.fill(0);
    PROBLEMS.forEach(function (p) {
      if (rec(p.s).done) for (var ci in p.c) companyDone[+ci]++;
    });
  }

  function rec(slug) { return progress[slug] || { done: 0, r: 0, how: "", at: 0 }; }

  function setRec(slug, patch) {
    var r = progress[slug] || { done: 0, r: 0, how: "", at: 0 };
    for (var k in patch) r[k] = patch[k];
    if (!r.done && !r.r && !r.how) delete progress[slug];
    else progress[slug] = r;
    queueSync(slug);
  }

  /* ---------- server sync: batch dirty slugs, retry on failure ---------- */
  var dirty = {}, syncTimer = null;

  function queueSync(slug) {
    dirty[slug] = progress[slug] || null;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(flushSync, 600);
  }

  function flushSync() {
    var payload = dirty;
    if (!Object.keys(payload).length) return;
    dirty = {};
    fetch("api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (res) {
      if (res.status === 401) { toast("Session expired — log in again"); showAuth(); throw 0; }
      if (!res.ok) throw 0;
    }).catch(function () {
      // put failed slugs back unless newer edits replaced them, retry later
      for (var k in payload) if (!(k in dirty)) dirty[k] = payload[k];
      toast("Sync failed — retrying");
      clearTimeout(syncTimer);
      syncTimer = setTimeout(flushSync, 4000);
    });
  }

  window.addEventListener("beforeunload", function () {
    if (Object.keys(dirty).length && navigator.sendBeacon) {
      navigator.sendBeacon("api/progress",
        new Blob([JSON.stringify(dirty)], { type: "application/json" }));
      dirty = {};
    }
  });

  /* ---------- dom refs ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var elBody = $("ptbody"), elMeta = $("resultMeta"), elMore = $("btnMore");
  var elCompanyList = $("companyList");
  var companyItemEls = []; // idx -> count span

  /* ---------- theme ---------- */
  (function initTheme() {
    var saved = localStorage.getItem(THEME_KEY);
    var dark = saved ? saved === "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
  })();
  $("btnTheme").addEventListener("click", function () {
    var el = document.documentElement;
    var dark = el.getAttribute("data-theme") === "dark";
    if (dark) el.removeAttribute("data-theme");
    else el.setAttribute("data-theme", "dark");
    localStorage.setItem(THEME_KEY, dark ? "light" : "dark");
  });

  /* ---------- helpers ---------- */
  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove("show"); }, 1800);
  }
  function dayKey(ms) {
    var d = new Date(ms);
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  /* ---------- company sidebar ---------- */
  function renderCompanies() {
    var q = state.companyQ.toLowerCase();
    var frag = document.createDocumentFragment();
    companyItemEls = [];

    var all = document.createElement("button");
    all.className = "company-item" + (state.company === -1 ? " active" : "");
    all.innerHTML = '<span class="c-name">All companies</span>' +
      '<span class="c-count"><span class="c-done">' + totalDone() + "</span>/" + PROBLEMS.length + "</span>";
    all.addEventListener("click", function () { selectCompany(-1); });
    frag.appendChild(all);
    companyItemEls[-1] = all.querySelector(".c-count");

    COMPANIES.forEach(function (name, i) {
      if (q && name.toLowerCase().indexOf(q) === -1) return;
      var b = document.createElement("button");
      b.className = "company-item" + (state.company === i ? " active" : "");
      b.innerHTML = '<span class="c-name">' + esc(name) + '</span>' +
        '<span class="c-count"><span class="c-done">' + companyDone[i] + "</span>/" + companyTotals[i] + "</span>";
      b.addEventListener("click", function () { selectCompany(i); });
      frag.appendChild(b);
      companyItemEls[i] = b.querySelector(".c-count");
    });
    elCompanyList.innerHTML = "";
    elCompanyList.appendChild(frag);
  }

  function updateCompanyCounts(p) {
    if (companyItemEls[-1])
      companyItemEls[-1].innerHTML = '<span class="c-done">' + totalDone() + "</span>/" + PROBLEMS.length;
    for (var ci in p.c) {
      var el = companyItemEls[+ci];
      if (el) el.innerHTML = '<span class="c-done">' + companyDone[+ci] + "</span>/" + companyTotals[+ci];
    }
  }

  function totalDone() {
    var n = 0;
    for (var s in progress) if (progress[s].done) n++;
    return n;
  }

  function selectCompany(i) {
    state.company = i;
    state.shown = PAGE;
    $("timeframeSel").disabled = i === -1;
    $("timeframeSel").title = i === -1 ? "Pick a company to filter by recency" : "";
    if (i === -1) { state.tf = 4; $("timeframeSel").value = "4"; }
    $("freqHead").textContent = i === -1 ? "Cos" : "Freq";
    $("brandSub").textContent = i === -1 ? "company-wise problem tracker" : COMPANIES[i];
    renderCompanies();
    renderTable();
  }

  /* ---------- filtering & sorting ---------- */
  function filtered() {
    var ci = state.company === -1 ? null : String(state.company);
    var anyDiff = Object.keys(state.diffs).length;
    var st = state.statuses;
    var anyStatus = st.done || st.todo || st.self || st.peeked;
    var q = state.q;

    var list = PROBLEMS.filter(function (p) {
      if (ci !== null) {
        var e = p.c[ci];
        if (!e) return false;
        if (state.tf < 3 && e[0] > state.tf) return false;
        if (state.tf === 3 && e[0] < 3) return false;
      }
      if (anyDiff && !state.diffs[p.d]) return false;
      if (state.topic && p.p.indexOf(state.topic) === -1) return false;
      if (q && p._q.indexOf(q) === -1) return false;
      if (anyStatus) {
        var r = rec(p.s);
        var ok = (st.done && r.done) || (st.todo && !r.done) ||
          (st.self && r.how === "self") || (st.peeked && r.how === "peek");
        if (!ok) return false;
      }
      return true;
    });

    var cmp;
    switch (state.sort) {
      case "title": cmp = function (a, b) { return a.t.localeCompare(b.t); }; break;
      case "diff": cmp = function (a, b) { return a.d - b.d || freqOf(b) - freqOf(a); }; break;
      case "acc": cmp = function (a, b) { return (b.a || 0) - (a.a || 0); }; break;
      case "companies": cmp = function (a, b) { return b._nc - a._nc; }; break;
      case "rating": cmp = function (a, b) { return rec(b.s).r - rec(a.s).r; }; break;
      case "recent": cmp = function (a, b) { return rec(b.s).at - rec(a.s).at; }; break;
      default: cmp = function (a, b) { return freqOf(b) - freqOf(a); };
    }
    list.sort(cmp);
    return list;

    function freqOf(p) {
      if (ci !== null) return p.c[ci][1];
      return p._nc; // proxy: breadth of companies
    }
  }

  /* ---------- table ---------- */
  var currentList = [];

  function renderTable() {
    currentList = filtered();
    var ci = state.company === -1 ? null : String(state.company);
    var n = Math.min(state.shown, currentList.length);
    var html = "";
    for (var i = 0; i < n; i++) html += rowHtml(currentList[i], ci);
    elBody.innerHTML = html;
    elMore.hidden = currentList.length <= n;
    elMore.textContent = "Show more (" + (currentList.length - n) + " left)";

    var doneN = currentList.reduce(function (a, p) { return a + (rec(p.s).done ? 1 : 0); }, 0);
    elMeta.textContent = currentList.length + " problems · " + doneN + " done" +
      (ci !== null ? " · " + COMPANIES[+ci] : "");
    renderHeader();
  }

  function rowHtml(p, ci) {
    var r = rec(p.s);
    var freqCell;
    if (ci !== null) {
      var e = p.c[ci];
      freqCell = e[1].toFixed(1) +
        (e[0] < 4 ? '<span class="tf-badge">' + TF_NAME[e[0]] + "</span>" : "");
    } else {
      freqCell = p._nc + '<span class="p-companies"> cos</span>';
    }
    return '<tr data-slug="' + esc(p.s) + '"' + (r.done ? ' class="row-done"' : "") + ">" +
      '<td><input type="checkbox" class="done-check" aria-label="Mark done"' + (r.done ? " checked" : "") + "></td>" +
      '<td class="p-title"><a href="https://leetcode.com/problems/' + esc(p.s) + '/" target="_blank" rel="noopener">' + esc(p.t) + "</a>" +
      '<div class="p-topics">' + esc(p.p.slice(0, 4).join(" · ")) + "</div></td>" +
      '<td><span class="diff-badge diff-' + p.d + '">' + DIFF_NAME[p.d].slice(0, 4).toUpperCase() + "</span></td>" +
      '<td class="num">' + freqCell + "</td>" +
      '<td class="num">' + (p.a != null ? p.a.toFixed(1) + "%" : "–") + "</td>" +
      '<td>' + ratingHtml(r.r) + "</td>" +
      '<td>' + stampHtml(r.how) + "</td>" +
      "</tr>";
  }

  function ratingHtml(r) {
    var h = '<div class="rating r' + r + '" role="group" aria-label="Felt difficulty, ' + (r || "not rated") + ' of 5">';
    for (var i = 1; i <= 5; i++)
      h += '<button data-r="' + i + '" title="' + i + '/5' + (i === r ? " (click to clear)" : "") + '"></button>';
    return h + "</div>";
  }

  function stampHtml(how) {
    var cls = how === "self" ? "self" : how === "peek" ? "peek" : "";
    var txt = how === "self" ? "Self" : how === "peek" ? "Peeked" : "— set —";
    return '<button class="stamp ' + cls + '" title="Cycle: self-solved → peeked at solution → unset">' + txt + "</button>";
  }

  /* one delegated listener for checkbox / rating / stamp */
  elBody.addEventListener("click", function (ev) {
    var tr = ev.target.closest("tr");
    if (!tr) return;
    var slug = tr.getAttribute("data-slug");
    var p = PROBLEMS.find(function (x) { return x.s === slug; });
    if (!p) return;

    if (ev.target.classList.contains("done-check")) {
      var done = ev.target.checked ? 1 : 0;
      var wasDone = rec(slug).done;
      setRec(slug, { done: done, at: done ? Date.now() : rec(slug).at });
      if (done !== wasDone) {
        var delta = done ? 1 : -1;
        for (var c in p.c) companyDone[+c] += delta;
        updateCompanyCounts(p);
      }
      tr.classList.toggle("row-done", !!done);
      renderHeader();
      return;
    }

    var rbtn = ev.target.closest(".rating button");
    if (rbtn) {
      var val = +rbtn.getAttribute("data-r");
      var cur = rec(slug).r;
      var next = cur === val ? 0 : val;
      markDoneImplicit(p, tr);
      setRec(slug, { r: next });
      rbtn.parentElement.outerHTML = ratingHtml(next);
      return;
    }

    if (ev.target.classList.contains("stamp")) {
      var how = rec(slug).how;
      var nextHow = how === "" ? "self" : how === "self" ? "peek" : "";
      if (nextHow) markDoneImplicit(p, tr);
      setRec(slug, { how: nextHow });
      ev.target.outerHTML = stampHtml(nextHow);
    }
  });

  function markDoneImplicit(p, tr) {
    if (rec(p.s).done) return;
    setRec(p.s, { done: 1, at: Date.now() });
    for (var c in p.c) companyDone[+c]++;
    updateCompanyCounts(p);
    tr.classList.add("row-done");
    tr.querySelector(".done-check").checked = true;
    renderHeader();
    toast("Marked done");
  }

  /* ---------- header progress ---------- */
  function renderHeader() {
    var doneD = [0, 0, 0], totD = [0, 0, 0];
    PROBLEMS.forEach(function (p) {
      totD[p.d]++;
      if (rec(p.s).done) doneD[p.d]++;
    });
    var total = PROBLEMS.length, done = doneD[0] + doneD[1] + doneD[2];
    var bar = $("gpBar");
    bar.innerHTML =
      '<span class="gp-e" style="width:' + (doneD[0] / total * 100) + '%"></span>' +
      '<span class="gp-m" style="width:' + (doneD[1] / total * 100) + '%"></span>' +
      '<span class="gp-h" style="width:' + (doneD[2] / total * 100) + '%"></span>';
    $("gpLabel").textContent = done + " / " + total + " solved · E " +
      doneD[0] + "/" + totD[0] + " · M " + doneD[1] + "/" + totD[1] + " · H " + doneD[2] + "/" + totD[2];
  }

  /* ---------- filters wiring ---------- */
  var debounce;
  $("problemSearch").addEventListener("input", function (e) {
    clearTimeout(debounce);
    debounce = setTimeout(function () {
      state.q = e.target.value.trim().toLowerCase();
      state.shown = PAGE;
      renderTable();
    }, 150);
  });
  $("companySearch").addEventListener("input", function (e) {
    state.companyQ = e.target.value.trim();
    renderCompanies();
  });
  $("diffChips").addEventListener("click", function (ev) {
    var b = ev.target.closest(".chip");
    if (!b) return;
    var d = +b.getAttribute("data-diff");
    if (state.diffs[d]) delete state.diffs[d]; else state.diffs[d] = true;
    b.classList.toggle("active");
    state.shown = PAGE;
    renderTable();
  });
  $("statusChips").addEventListener("click", function (ev) {
    var b = ev.target.closest(".chip");
    if (!b) return;
    var s = b.getAttribute("data-status");
    state.statuses[s] = !state.statuses[s];
    b.classList.toggle("active");
    state.shown = PAGE;
    renderTable();
  });
  $("timeframeSel").addEventListener("change", function (e) {
    state.tf = +e.target.value;
    state.shown = PAGE;
    renderTable();
  });
  $("topicSel").addEventListener("change", function (e) {
    state.topic = e.target.value;
    state.shown = PAGE;
    renderTable();
  });
  $("sortSel").addEventListener("change", function (e) {
    state.sort = e.target.value;
    state.shown = PAGE;
    renderTable();
  });
  elMore.addEventListener("click", function () {
    state.shown += PAGE;
    renderTable();
  });

  /* topics dropdown */
  (function () {
    var sel = $("topicSel");
    Object.keys(topicSet).sort().forEach(function (t) {
      var o = document.createElement("option");
      o.value = t; o.textContent = t;
      sel.appendChild(o);
    });
  })();

  /* ---------- view tabs ---------- */
  $("tabProblems").addEventListener("click", function () { switchView("problems"); });
  $("tabStats").addEventListener("click", function () { switchView("stats"); });
  function switchView(v) {
    state.view = v;
    $("viewProblems").hidden = v !== "problems";
    $("viewStats").hidden = v !== "stats";
    $("tabProblems").classList.toggle("active", v === "problems");
    $("tabStats").classList.toggle("active", v === "stats");
    $("tabProblems").setAttribute("aria-selected", v === "problems");
    $("tabStats").setAttribute("aria-selected", v === "stats");
    if (v === "stats") renderStats();
  }

  /* ---------- export / import ---------- */
  $("btnExport").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify({ version: 1, exported: new Date().toISOString(), progress: progress }, null, 1)],
      { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "lc-ledger-progress-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Progress exported");
  });
  $("btnImport").addEventListener("click", function () { $("importFile").click(); });
  $("importFile").addEventListener("change", function (e) {
    var f = e.target.files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var obj = JSON.parse(rd.result);
        var incoming = obj.progress || obj;
        var n = 0;
        for (var slug in incoming) {
          var r = incoming[slug];
          if (r && typeof r === "object") { progress[slug] = r; queueSync(slug); n++; }
        }
        flushSync();
        recountCompanyDone();
        renderCompanies();
        renderTable();
        if (state.view === "stats") renderStats();
        toast("Imported " + n + " entries");
      } catch (err) { toast("Import failed — not valid JSON"); }
    };
    rd.readAsText(f);
    e.target.value = "";
  });

  /* ---------- stats ---------- */
  function renderStats() {
    var doneList = PROBLEMS.filter(function (p) { return rec(p.s).done; });
    var total = PROBLEMS.length, done = doneList.length;

    var doneD = [0, 0, 0], totD = [0, 0, 0];
    PROBLEMS.forEach(function (p) { totD[p.d]++; });
    doneList.forEach(function (p) { doneD[p.d]++; });

    var self = 0, peek = 0, ratings = [0, 0, 0, 0, 0, 0], ratedSum = 0, ratedN = 0;
    doneList.forEach(function (p) {
      var r = rec(p.s);
      if (r.how === "self") self++;
      else if (r.how === "peek") peek++;
      ratings[r.r]++;
      if (r.r) { ratedSum += r.r; ratedN++; }
    });
    var unmarked = done - self - peek;

    /* activity by day */
    var byDay = {}, last7 = 0, now = Date.now();
    doneList.forEach(function (p) {
      var at = rec(p.s).at;
      if (!at) return;
      byDay[dayKey(at)] = (byDay[dayKey(at)] || 0) + 1;
      if (now - at < 7 * 864e5) last7++;
    });
    var streak = 0;
    for (var d = 0; ; d++) {
      var k = dayKey(now - d * 864e5);
      if (byDay[k]) streak++;
      else if (d === 0) continue; // today empty doesn't break streak yet
      else break;
    }

    /* per-topic */
    var topicTot = {}, topicDone = {};
    PROBLEMS.forEach(function (p) {
      p.p.forEach(function (t) {
        topicTot[t] = (topicTot[t] || 0) + 1;
        if (rec(p.s).done) topicDone[t] = (topicDone[t] || 0) + 1;
      });
    });
    var topTopics = Object.keys(topicTot)
      .sort(function (a, b) { return (topicDone[b] || 0) - (topicDone[a] || 0) || topicTot[b] - topicTot[a]; })
      .slice(0, 15);

    /* per-company coverage, ranked by your progress then size */
    var topCompanies = COMPANIES.map(function (_, i) { return i; })
      .sort(function (a, b) { return companyDone[b] - companyDone[a] || companyTotals[b] - companyTotals[a]; })
      .slice(0, 15);

    var h = "";

    /* tiles */
    h += '<div class="stat-tiles">' +
      tile("Solved", done, pct(done, total) + " of " + total) +
      tile("Self-solved", self, done ? pct(self, self + peek || 1) + " of marked" : "—") +
      tile("Avg felt difficulty", ratedN ? (ratedSum / ratedN).toFixed(1) : "—", ratedN + " rated") +
      tile("Last 7 days", last7, "problems solved") +
      tile("Streak", streak + "d", "consecutive days") +
      "</div>";

    h += '<div class="stats-grid">';

    /* difficulty */
    h += '<div class="panel"><h3>By difficulty</h3>';
    var maxD = Math.max(totD[0], totD[1], totD[2]);
    ["--easy", "--medium", "--hard"].forEach(function (v, i) {
      h += barRow(DIFF_NAME[i], doneD[i], totD[i], maxD, "var(" + v + ")");
    });
    h += "</div>";

    /* rating histogram */
    h += '<div class="panel"><h3>Felt difficulty (your ratings)</h3>';
    if (done === 0) h += '<p class="empty-note">Solve and rate problems to see this.</p>';
    else {
      var maxR = Math.max.apply(null, ratings.concat(1));
      var rColors = ["var(--easy)", "var(--easy)", "var(--medium)", "var(--hard)", "var(--hard)"];
      for (var i2 = 1; i2 <= 5; i2++)
        h += barRow(i2 + " / 5" + (i2 === 1 ? " · breeze" : i2 === 5 ? " · brutal" : ""), ratings[i2], null, maxR, rColors[i2 - 1]);
      h += barRow("Not rated", ratings[0], null, maxR, "var(--muted)");
    }
    h += "</div>";

    /* self vs peeked */
    h += '<div class="panel"><h3>Solved how</h3>';
    if (done === 0) h += '<p class="empty-note">Nothing solved yet.</p>';
    else {
      h += '<div class="split-bar">' +
        seg(self, done, "var(--stamp-self)") +
        seg(peek, done, "var(--stamp-peek)") +
        seg(unmarked, done, "var(--surface-2)") + "</div>" +
        '<div class="split-legend">' +
        leg("var(--stamp-self)", "Self " + self + " (" + pct(self, done) + ")") +
        leg("var(--stamp-peek)", "Peeked " + peek + " (" + pct(peek, done) + ")") +
        leg("var(--surface-2)", "Unmarked " + unmarked) + "</div>";
    }
    h += "</div>";

    /* activity heatmap */
    h += '<div class="panel"><h3>Activity — last 26 weeks</h3>' + heatmap(byDay) + "</div>";

    /* topics */
    h += '<div class="panel wide"><h3>Topics — your coverage</h3>';
    var maxT = topTopics.length ? topicTot[topTopics[0]] : 1;
    topTopics.forEach(function (t) {
      maxT = Math.max(maxT, topicTot[t]);
    });
    topTopics.forEach(function (t) {
      h += barRow(t, topicDone[t] || 0, topicTot[t], maxT, "var(--seq-4)");
    });
    h += "</div>";

    /* companies */
    h += '<div class="panel wide"><h3>Companies — your coverage</h3>';
    var maxC = 1;
    topCompanies.forEach(function (i) { maxC = Math.max(maxC, companyTotals[i]); });
    topCompanies.forEach(function (i) {
      h += barRow(COMPANIES[i], companyDone[i], companyTotals[i], maxC, "var(--seq-4)");
    });
    if (done === 0) h += '<p class="empty-note">Ranked by your solved count once you start.</p>';
    h += "</div>";

    h += "</div>";
    $("statsInner").innerHTML = h;

    function tile(label, value, sub) {
      return '<div class="tile"><div class="t-label">' + label + '</div>' +
        '<div class="t-value">' + value + '</div><div class="t-sub">' + sub + "</div></div>";
    }
    function pct(a, b) { return b ? Math.round(a / b * 100) + "%" : "0%"; }
    function barRow(label, val, total2, max, color) {
      var w = max ? Math.max(val / max * 100, val ? 1.5 : 0) : 0;
      var tw = total2 != null && max ? Math.max(total2 / max * 100, total2 ? 1.5 : 0) : 0;
      var track = total2 != null
        ? '<div class="b-track"><div class="b-fill" style="width:' + (tw ? val / total2 * tw : 0) + '%;background:' + color + '"></div>' +
          '<div class="b-fill" style="width:' + (tw - (tw ? val / total2 * tw : 0)) + '%;background:var(--surface-2);border:1px solid var(--grid);border-left:none"></div></div>'
        : '<div class="b-track"><div class="b-fill" style="width:' + w + '%;background:' + color + '"></div></div>';
      var valTxt = total2 != null ? val + " / " + total2 : String(val);
      return '<div class="bar-row"><div class="b-label" title="' + esc(label) + '">' + esc(label) + "</div>" +
        track + '<div class="b-val">' + valTxt + "</div></div>";
    }
    function seg(v, tot, color) {
      return v ? '<span style="width:' + (v / tot * 100) + "%;background:" + color + '"></span>' : "";
    }
    function leg(color, text) {
      return '<span><span class="dot" style="background:' + color + '"></span>' + text + "</span>";
    }
  }

  function heatmap(byDay) {
    var weeks = 26, cells = "";
    var today = new Date(); today.setHours(12, 0, 0, 0);
    var start = new Date(today.getTime() - (weeks * 7 - 1) * 864e5);
    // align start to Sunday
    start = new Date(start.getTime() - start.getDay() * 864e5);
    var seq = ["var(--surface-2)", "var(--seq-1)", "var(--seq-2)", "var(--seq-4)", "var(--seq-5)"];
    var any = false;
    for (var t = start.getTime(); t <= today.getTime(); t += 864e5) {
      var n = byDay[dayKey(t)] || 0;
      if (n) any = true;
      var lvl = n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4;
      cells += '<span class="cell" style="background:' + seq[lvl] + '" title="' +
        new Date(t).toDateString() + ": " + n + ' solved"></span>';
    }
    var legend = '<div class="heat-legend">less ' +
      seq.map(function (c) { return '<span class="cell" style="background:' + c + '"></span>'; }).join("") +
      " more</div>";
    return (any ? "" : '<p class="empty-note">Solves land here day by day.</p>') +
      '<div class="heatmap">' + cells + "</div>" + legend;
  }

  /* ---------- sticky offsets track real topbar height ---------- */
  function syncTopbarH() {
    document.documentElement.style.setProperty(
      "--topbar-h", document.querySelector(".topbar").offsetHeight + "px");
  }
  window.addEventListener("resize", syncTopbarH);

  /* ---------- auth ---------- */
  function showAuth(msg) {
    $("authOverlay").hidden = false;
    $("userBadge").hidden = true;
    $("btnLogout").hidden = true;
    $("authErr").textContent = msg || "";
    $("authEmail").focus();
  }

  function afterLogin(email) {
    $("authOverlay").hidden = true;
    $("userBadge").textContent = email;
    $("userBadge").hidden = false;
    $("btnLogout").hidden = false;
    fetch("api/progress").then(function (res) { return res.json(); }).then(function (p) {
      progress = p;
      migrateLocal();
      recountCompanyDone();
      syncTopbarH();
      renderCompanies();
      renderTable();
      if (state.view === "stats") renderStats();
    }).catch(function () { toast("Could not load progress"); });
  }

  /* one-time migration from the old localStorage-only version */
  function migrateLocal() {
    var localRaw = localStorage.getItem(STORE_KEY);
    if (!localRaw || Object.keys(progress).length) return;
    try {
      var local = JSON.parse(localRaw) || {};
      var n = 0;
      for (var slug in local) {
        if (local[slug] && typeof local[slug] === "object") {
          progress[slug] = local[slug];
          queueSync(slug);
          n++;
        }
      }
      if (n) { flushSync(); toast("Moved " + n + " entries from this browser to your account"); }
      localStorage.removeItem(STORE_KEY);
    } catch (e) { /* ignore corrupt leftovers */ }
  }

  function doAuth(path) {
    var email = $("authEmail").value.trim();
    var password = $("authPass").value;
    $("authErr").textContent = "";
    fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email, password: password })
    }).then(function (res) {
      return res.json().then(function (j) { return { ok: res.ok, j: j }; });
    }).then(function (r) {
      if (!r.ok) { $("authErr").textContent = r.j.error || "Something went wrong."; return; }
      $("authPass").value = "";
      afterLogin(r.j.email);
    }).catch(function () { $("authErr").textContent = "Server unreachable."; });
  }

  $("authForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    doAuth("api/login");
  });
  $("btnRegister").addEventListener("click", function () {
    if (!$("authForm").reportValidity()) return;
    doAuth("api/register");
  });
  $("btnLogout").addEventListener("click", function () {
    flushSync();
    fetch("api/logout", { method: "POST" }).then(function () {
      progress = {};
      recountCompanyDone();
      renderCompanies();
      renderTable();
      showAuth();
    });
  });

  /* ---------- boot ---------- */
  syncTopbarH();
  renderCompanies();
  renderTable();
  fetch("api/me").then(function (res) {
    if (!res.ok) throw 0;
    return res.json();
  }).then(function (j) { afterLogin(j.email); })
    .catch(function () { showAuth(); });
})();
