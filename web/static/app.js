"use strict";

const $ = (s) => document.querySelector(s);
const ROW = 28;
const CELL_PX = 20;
// Like Disk Inventory X, the biggest file types each get their own colour; the
// long tail falls back to a muted tint of its category.
const PALETTE = ["#9b99ff", "#ff6b6b", "#ffb347", "#34d399", "#60a5fa", "#f472b6", "#facc15", "#22d3ee", "#c084fc", "#a3e635", "#fb923c", "#2dd4bf", "#e879f9", "#93c5fd", "#fda4af", "#86efac"];
const NO_EXT = "#9fb2b5";
const FOLDER = "#3f5255";

const state = {
  focus: "/",
  selected: null,
  hover: null,
  sortKey: "size",
  sortFlip: false,
  filters: { q: "", kind: "", min: 0, olderDays: 0, files: false },
  view: "tree",
  status: null,
  cats: [],
  extCat: {},
  catById: {},
  expanded: new Set(),
  kids: new Map(),
  results: null,
  kinds: [],
  tick: 0,
  timer: null,
  extColor: new Map(),
};

function assignExtColors(kinds) {
  const used = new Set(state.extColor.values());
  for (const k of kinds.slice(0, 24)) {
    if (state.extColor.size >= PALETTE.length) break;
    if (!k.ext || state.extColor.has(k.ext)) continue;
    const c = PALETTE.find((p) => !used.has(p));
    state.extColor.set(k.ext, c);
    used.add(c);
  }
}

const muteCache = new Map();
function muted(hex) {
  let v = muteCache.get(hex);
  if (!v) {
    const n = parseInt(hex.slice(1), 16);
    const mix = (c, g) => Math.round(c * 0.45 + g * 0.55);
    const r = mix((n >> 16) & 255, 0x55), g = mix((n >> 8) & 255, 0x66), b = mix(n & 255, 0x68);
    v = "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
    muteCache.set(hex, v);
  }
  return v;
}

function fileColor(name) {
  const ext = extOf(name);
  if (!ext) return NO_EXT;
  return state.extColor.get(ext) || muted(state.catById[catOf(name)]?.color || "#7b8a8d");
}

// ---------- helpers ----------

function fmtBytes(b) {
  if (b == null) return "–";
  const u = ["B", "kB", "MB", "GB", "TB", "PB"];
  let i = 0;
  let v = b;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return (i === 0 ? v : v >= 100 ? v.toFixed(0) : v.toFixed(1)) + " " + u[i];
}
const nf = new Intl.NumberFormat();
const fmtNum = (n) => (n == null ? "–" : nf.format(n));
const fmtDate = (t) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "–");
function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s";
}
const join = (dir, name) => (dir === "/" ? "/" : dir + "/") + name;
const parentOf = (p) => (p === "/" ? "/" : p.slice(0, p.lastIndexOf("/")) || "/");
const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
const extOf = (name) => {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : "";
};
const catOf = (name) => state.extCat[extOf(name)] || "other";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const shq = (s) => "'" + s.replace(/'/g, "'\\''") + "'";

function hostPath(p) {
  const root = (state.status?.hostRoot || "").replace(/\/+$/, "");
  return p === "/" ? root || "/" : root + p;
}

async function api(path, params = {}) {
  const u = new URL(path, location.href);
  for (const [k, v] of Object.entries(params)) if (v !== "" && v != null && v !== 0 && v !== false) u.searchParams.set(k, v);
  const r = await fetch(u);
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return (r.headers.get("content-type") || "").includes("json") ? r.json() : r.text();
}

let toastTimer;
function toast(html, ms = 3500) {
  const t = $("#toast");
  t.innerHTML = html;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

async function copy(text, html, ms) {
  try {
    await navigator.clipboard.writeText(text);
    toast(html, ms);
  } catch {
    toast("Could not copy. Your browser blocked the clipboard.");
  }
}

const sortParam = () => (state.sortFlip ? "-" : "") + state.sortKey;
const filtersActive = () => {
  const f = state.filters;
  return !!(f.q || f.kind || f.min || f.olderDays || f.files);
};
const filterParams = () => ({ q: state.filters.q, kind: state.filters.kind, min: state.filters.min, olderDays: state.filters.olderDays, type: state.filters.files ? "files" : "" });

// ---------- treemap ----------

function colorOf(node) {
  if (node.r) return "#4c5c5f";
  if (node.d) return node.p ? "#2b4044" : FOLDER;
  return fileColor(node.n);
}

const map = new Treemap.Map($("#tm"), $("#tm-overlay"), colorOf);

function leafMatches(l) {
  const n = l.node;
  if (n.r) return false;
  const f = state.filters;
  if (f.files && n.d) return false;
  if (f.kind && (n.d || catOf(n.n) !== f.kind)) return false;
  if (f.min && n.s < f.min) return false;
  if (f.olderDays && n.t && n.t > Date.now() / 1000 - f.olderDays * 86400) return false;
  if (f.q && !l.path.toLowerCase().includes(f.q.toLowerCase())) return false;
  return true;
}

function drawOverlay() {
  map.drawOverlay({ hover: state.hover, selected: state.selected, match: filtersActive() ? leafMatches : null });
}

async function loadMap() {
  const el = $("#map");
  const cells = Math.max(500, Math.round((el.clientWidth * el.clientHeight) / CELL_PX));
  const tree = await api("/api/tree", { path: state.focus, cells });
  map.setData(tree, state.focus);
  map.render();
  drawOverlay();
  $("#map-empty").hidden = map.leaves.length > 0;
}

function resizeMap() {
  const el = $("#map");
  map.resize(el.clientWidth, el.clientHeight);
  if (map.tree) {
    map.layout();
    map.render();
    drawOverlay();
  }
}

let resizeTimer;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    resizeMap();
    loadMap().catch(() => {});
  }, 120);
}).observe($("#map"));

const overlay = $("#tm-overlay");
overlay.addEventListener("mousemove", (e) => {
  const l = map.hit(e.offsetX, e.offsetY);
  if (l !== state.hover) {
    state.hover = l;
    drawOverlay();
    showInspector(l ? leafInfo(l) : selectedInfo());
  }
});
overlay.addEventListener("mouseleave", () => {
  state.hover = null;
  drawOverlay();
  showInspector(selectedInfo());
});
overlay.addEventListener("click", (e) => {
  const l = map.hit(e.offsetX, e.offsetY);
  if (!l || l.node.r) return;
  select(l.path, leafInfo(l), true);
});
// One level deeper toward the clicked tile, the way you would walk into folders.
function stepToward(path) {
  const rel = path.slice(state.focus === "/" ? 1 : state.focus.length + 1).split("/");
  return rel.length > 1 || (rel.length === 1 && isDirPath(path)) ? join(state.focus, rel[0]) : null;
}
const isDirPath = (path) => map.dirs.some((d) => d.path === path) || map.leaves.some((l) => l.path === path && l.node.d);

overlay.addEventListener("dblclick", (e) => {
  const l = map.hit(e.offsetX, e.offsetY);
  if (!l) return;
  const target = stepToward(l.node.r ? parentOf(l.path) + "/x" : l.path);
  if (target) focusOn(target);
});

function leafInfo(l) {
  const n = l.node;
  if (n.r) return { name: "Small items", path: parentOf(l.path), size: n.s, files: n.f, rest: true };
  return { name: n.n, path: l.path, size: n.s, files: n.d ? n.f : null, mtime: n.t, dir: n.d, pending: n.p };
}

// ---------- inspector ----------

let selectedEntry = null;
const selectedInfo = () => selectedEntry;

function showInspector(info) {
  const has = !!info;
  $("#i-name").textContent = has ? info.name || hostPath("/") : "Hover or click a tile";
  $("#i-path").textContent = has ? hostPath(info.path) : "Double-click a folder to zoom in. Backspace goes up.";
  $("#i-size").textContent = has ? fmtBytes(info.size) + (info.pending ? " so far" : "") : "–";
  $("#i-files").textContent = has && info.files != null ? fmtNum(info.files) : "–";
  $("#i-date").textContent = has ? fmtDate(info.mtime) : "–";
  let kind = "–";
  let color = "";
  if (has) {
    if (info.rest) kind = "Grouped";
    else if (info.dir) kind = info.pending ? "Folder (scanning)" : "Folder";
    else {
      const c = state.catById[catOf(info.name)];
      kind = (extOf(info.name) ? "." + extOf(info.name) + " · " : "") + (c ? c.label : "Other");
      color = c ? c.color : "";
    }
  }
  $("#i-kind").textContent = kind;
  $("#i-swatch").style.background = has && !info.dir && !info.rest ? fileColor(info.name) : info?.dir ? FOLDER : "";
}

function updateActions() {
  const e = selectedEntry;
  $("#a-zoom").disabled = !e || e.path === state.focus || !(e.dir || e.path.split("/").length > state.focus.split("/").length + 1);
  $("#a-path").disabled = !e;
  $("#a-finder").disabled = !e;
}

function select(path, info, reveal) {
  state.selected = path;
  selectedEntry = info;
  drawOverlay();
  showInspector(info);
  updateActions();
  if (reveal) revealInList(path);
  renderRows();
}

$("#a-zoom").addEventListener("click", () => {
  const e = selectedEntry;
  if (!e) return;
  const t = e.dir ? stepToward(e.path) : stepToward(parentOf(e.path) + "/x");
  if (t) focusOn(t);
});
$("#a-path").addEventListener("click", () => {
  const p = hostPath(selectedEntry.path);
  copy(p, "Copied path <code>" + esc(p) + "</code>");
});
$("#a-finder").addEventListener("click", () => {
  const cmd = "open -R " + shq(hostPath(selectedEntry.path));
  copy(cmd, "Copied. Paste in Terminal to reveal it in Finder:<br><code>" + esc(cmd) + "</code>", 6000);
});

// ---------- breadcrumb & focus ----------

function renderCrumbs() {
  const nav = $("#crumbs");
  nav.textContent = "";
  const parts = state.focus === "/" ? [] : state.focus.slice(1).split("/");
  const mk = (label, path) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = hostPath(path);
    b.addEventListener("click", () => focusOn(path));
    nav.appendChild(b);
  };
  mk(hostPath("/"), "/");
  let p = "";
  for (const part of parts) {
    p += "/" + part;
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "›";
    nav.appendChild(sep);
    mk(part, p);
  }
}

async function focusOn(path) {
  state.focus = path;
  state.expanded.clear();
  state.hover = null;
  renderCrumbs();
  updateActions();
  await Promise.all([loadMap(), loadChildren(path), loadKinds(), filtersActive() ? loadResults() : null]);
  renderRows();
  $("#rows").scrollTop = 0;
}

// ---------- list: tree view & results ----------

async function loadChildren(path) {
  const data = await api("/api/children", { path, sort: sortParam() });
  state.kids.set(path, data.children);
  return data.children;
}

async function loadResults() {
  const data = await api("/api/search", { path: state.focus, sort: sortParam(), limit: 1000, ...filterParams() });
  state.results = data;
  $("#results-count").textContent = fmtNum(data.total);
}

function treeRows() {
  const out = [];
  const walk = (path, depth) => {
    const kids = state.kids.get(path);
    if (!kids) return;
    for (const e of kids) {
      out.push({ e, depth });
      if (e.dir && state.expanded.has(e.path)) walk(e.path, depth + 1);
    }
  };
  walk(state.focus, 0);
  return out;
}

let rows = [];
function renderRows() {
  const box = $("#rows");
  const resultsMode = state.view === "results";
  rows = resultsMode ? (state.results?.results || []).map((e) => ({ e, depth: 0 })) : treeRows();
  $("#rows-spacer").style.height = rows.length * ROW + "px";
  for (const el of box.querySelectorAll(".row, .empty-note")) el.remove();
  if (!rows.length) {
    const note = document.createElement("div");
    note.className = "empty-note";
    note.textContent = resultsMode ? (state.results ? "No matches. Loosen a filter." : "Loading…") : state.status?.running ? "Scanning…" : "Empty folder";
    box.appendChild(note);
    return;
  }
  const first = Math.max(0, Math.floor(box.scrollTop / ROW) - 10);
  const last = Math.min(rows.length, Math.ceil((box.scrollTop + box.clientHeight) / ROW) + 10);
  const parentSize = (e) => {
    if (resultsMode) return state.results.results[0]?.size || 1;
    const pp = parentOf(e.path);
    const siblings = state.kids.get(pp) || [];
    return siblings.reduce((a, x) => a + x.size, 0) || 1;
  };
  const sums = new Map();
  const frag = document.createDocumentFragment();
  for (let i = first; i < last; i++) {
    const { e, depth } = rows[i];
    const pp = parentOf(e.path);
    if (!sums.has(pp)) sums.set(pp, parentSize(e));
    const pct = Math.min(100, (e.size / sums.get(pp)) * 100);
    const color = e.dir ? (e.pending ? "#2b4044" : "#5b7377") : fileColor(e.name);
    const div = document.createElement("div");
    div.className = "row" + (state.selected === e.path ? " sel" : "");
    div.style.top = i * ROW + "px";
    div.dataset.i = i;
    const open = state.expanded.has(e.path);
    const caret = e.dir && !resultsMode ? `<button class="caret ${open ? "open" : ""} ${e.hasKids || e.pending ? "" : "none"}" type="button" aria-label="${open ? "Collapse" : "Expand"}"><svg viewBox="0 0 10 10"><path d="M3 1.5 7 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : "";
    const label = resultsMode
      ? `<span class="two"><span class="label">${esc(e.name)}</span><span class="sub">${esc(parentOf(e.path))}</span></span>`
      : `<span class="label">${esc(e.name)}</span>`;
    div.innerHTML =
      `<span class="name" style="padding-left:${depth * 16}px">${caret}<span class="ico ${e.dir ? "dir" : ""}" style="background:${color}"></span>${label}</span>` +
      `<span class="num size ${e.pending ? "pending" : ""}">${fmtBytes(e.size)}</span>` +
      `<span class="pct" title="${pct.toFixed(1)}%"><i style="width:${pct}%"></i></span>` +
      `<span class="num">${e.dir ? fmtNum(e.files) : ""}</span>` +
      `<span class="num">${fmtDate(e.mtime)}</span>`;
    frag.appendChild(div);
  }
  box.appendChild(frag);
}

$("#rows").addEventListener("scroll", () => requestAnimationFrame(renderRows));

$("#rows").addEventListener("click", async (ev) => {
  const rowEl = ev.target.closest(".row");
  if (!rowEl) return;
  const { e } = rows[+rowEl.dataset.i];
  if (ev.target.closest(".caret")) {
    await toggle(e.path);
    return;
  }
  select(e.path, entryInfo(e), false);
});

$("#rows").addEventListener("dblclick", (ev) => {
  const rowEl = ev.target.closest(".row");
  if (!rowEl || ev.target.closest(".caret")) return;
  const { e } = rows[+rowEl.dataset.i];
  focusOn(e.dir ? e.path : parentOf(e.path));
});

$("#rows").addEventListener("keydown", async (ev) => {
  const i = rows.findIndex((r) => r.e.path === state.selected);
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    const n = rows[Math.max(0, Math.min(rows.length - 1, i + (ev.key === "ArrowDown" ? 1 : -1)))];
    if (n) {
      select(n.e.path, entryInfo(n.e), false);
      scrollRowIntoView(rows.indexOf(n));
    }
  } else if ((ev.key === "ArrowRight" || ev.key === "ArrowLeft") && i >= 0 && state.view === "tree") {
    const e = rows[i].e;
    const open = state.expanded.has(e.path);
    if (e.dir && (ev.key === "ArrowRight") !== open) await toggle(e.path);
  } else if (ev.key === "Enter" && i >= 0) {
    const e = rows[i].e;
    focusOn(e.dir ? e.path : parentOf(e.path));
  }
});

function entryInfo(e) {
  return { name: e.name, path: e.path, size: e.size, files: e.dir ? e.files : null, mtime: e.mtime, dir: e.dir, pending: e.pending };
}

async function toggle(path) {
  if (state.expanded.has(path)) state.expanded.delete(path);
  else {
    state.expanded.add(path);
    if (!state.kids.has(path)) await loadChildren(path);
  }
  renderRows();
}

function scrollRowIntoView(i) {
  const box = $("#rows");
  const top = i * ROW;
  if (top < box.scrollTop) box.scrollTop = top;
  else if (top + ROW > box.scrollTop + box.clientHeight) box.scrollTop = top + ROW - box.clientHeight;
}

async function revealInList(path) {
  if (state.view !== "tree") return;
  const parts = path.slice(state.focus === "/" ? 1 : state.focus.length + 1).split("/");
  let p = state.focus;
  for (const part of parts.slice(0, -1)) {
    p = join(p, part);
    state.expanded.add(p);
    if (!state.kids.has(p)) await loadChildren(p).catch(() => {});
  }
  renderRows();
  const i = rows.findIndex((r) => r.e.path === path);
  if (i >= 0) {
    const box = $("#rows");
    box.scrollTop = Math.max(0, i * ROW - box.clientHeight / 2);
    renderRows();
  }
}

function setView(v) {
  state.view = v;
  $("#tab-tree").setAttribute("aria-selected", v === "tree");
  $("#tab-results").setAttribute("aria-selected", v === "results");
  $("#rows").scrollTop = 0;
  renderRows();
}
$("#tab-tree").addEventListener("click", () => setView("tree"));
$("#tab-results").addEventListener("click", () => {
  if (filtersActive()) setView("results");
});

function renderSortHeader() {
  for (const b of document.querySelectorAll("#thead [data-sort]")) {
    const on = b.dataset.sort === state.sortKey;
    b.classList.toggle("on", on);
    const base = b.textContent.replace(/ [↑↓]$/, "");
    const asc = state.sortKey === "name" ? !state.sortFlip : state.sortFlip;
    b.textContent = on ? base + (asc ? " ↑" : " ↓") : base;
  }
}
$("#thead").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-sort]");
  if (!b) return;
  if (state.sortKey === b.dataset.sort) state.sortFlip = !state.sortFlip;
  else {
    state.sortKey = b.dataset.sort;
    state.sortFlip = false;
  }
  renderSortHeader();
  await refreshLists();
});

async function refreshLists() {
  const paths = [state.focus, ...[...state.expanded].filter((p) => state.kids.has(p))].slice(0, 60);
  await Promise.all(paths.map((p) => loadChildren(p).catch(() => state.expanded.delete(p))));
  if (filtersActive()) await loadResults();
  renderRows();
}

// ---------- kinds ----------

async function loadKinds() {
  state.kinds = await api("/api/kinds", { path: state.focus });
  const before = state.extColor.size;
  assignExtColors(state.kinds);
  renderKinds();
  if (state.extColor.size !== before && map.tree) {
    map.layout();
    map.render();
    drawOverlay();
  }
}

function renderKinds() {
  const byCat = new Map(state.cats.map((c) => [c.id, { ...c, bytes: 0, files: 0 }]));
  for (const k of state.kinds) {
    const c = byCat.get(k.category);
    if (c) {
      c.bytes += k.bytes;
      c.files += k.files;
    }
  }
  const cats = [...byCat.values()].filter((c) => c.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const max = cats[0]?.bytes || 1;
  $("#cats").innerHTML = cats
    .map(
      (c) =>
        `<button type="button" class="cat ${state.filters.kind === c.id ? "on" : ""} ${state.filters.kind && state.filters.kind !== c.id ? "dim" : ""}" data-kind="${c.id}" title="${fmtNum(c.files)} files">` +
        `<span class="ico cat-ico"></span><span>${esc(c.label)}</span><span class="sz">${fmtBytes(c.bytes)}</span>` +
        `<span class="bar"><i style="width:${(c.bytes / max) * 100}%"></i></span></button>`,
    )
    .join("");
  $("#exts").innerHTML = state.kinds
    .slice(0, 60)
    .map((k) => {
      const dim = state.filters.kind && state.filters.kind !== k.category ? "dim" : "";
      const color = k.ext ? state.extColor.get(k.ext) || muted(state.catById[k.category]?.color || "#7b8a8d") : NO_EXT;
      return `<button type="button" class="ext ${dim}" data-ext="${esc(k.ext)}" title="${fmtNum(k.files)} files"><span class="ico" style="background:${color}"></span><span><span class="nm">${k.ext ? "." + esc(k.ext) : "(none)"}</span> <span class="cnt">${fmtNum(k.files)}</span></span><span class="sz">${fmtBytes(k.bytes)}</span></button>`;
    })
    .join("");
}

$("#cats").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-kind]");
  if (!b) return;
  const k = b.dataset.kind;
  $("#f-kind").value = state.filters.kind === k ? "" : k;
  onFilterChange();
});
$("#exts").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-ext]");
  if (!b || !b.dataset.ext) return;
  $("#q").value = "." + b.dataset.ext;
  onFilterChange();
});

// ---------- filters ----------

let filterTimer;
function onFilterChange() {
  const f = state.filters;
  f.q = $("#q").value.trim();
  f.kind = $("#f-kind").value;
  f.min = +$("#f-min").value;
  f.olderDays = +$("#f-age").value;
  f.files = $("#f-files").checked;
  $(".search").classList.toggle("on", !!f.q);
  $("#f-kind").classList.toggle("on", !!f.kind);
  $("#f-min").classList.toggle("on", !!f.min);
  $("#f-age").classList.toggle("on", !!f.olderDays);
  $("#clear").hidden = !filtersActive();
  $("#tab-results").disabled = !filtersActive();
  drawOverlay();
  renderKinds();
  clearTimeout(filterTimer);
  filterTimer = setTimeout(async () => {
    if (filtersActive()) {
      state.results = null;
      await loadResults();
      setView("results");
    } else {
      state.results = null;
      $("#results-count").textContent = "";
      setView("tree");
    }
  }, 180);
}
for (const id of ["#q", "#f-kind", "#f-min", "#f-age", "#f-files"]) {
  $(id).addEventListener(id === "#q" ? "input" : "change", onFilterChange);
}
$("#clear").addEventListener("click", () => {
  $("#q").value = "";
  $("#f-kind").value = "";
  $("#f-min").value = "0";
  $("#f-age").value = "0";
  $("#f-files").checked = false;
  onFilterChange();
});

$("#copy-ai").addEventListener("click", async () => {
  try {
    const text = await api("/api/export", { path: state.focus, limit: 300, ...filterParams() });
    const n = Math.max(0, text.trim().split("\n").length - 4);
    copy(text, `Copied ${n} items for AI: names, sizes, types and dates. No file contents.`);
  } catch (e) {
    toast("Export failed: " + esc(e.message));
  }
});

// ---------- keyboard ----------

document.addEventListener("keydown", (ev) => {
  const typing = ev.target.matches("input, select, textarea");
  if (ev.key === "/" && !typing) {
    ev.preventDefault();
    $("#q").focus();
  } else if (ev.key === "Escape" && (ev.target === $("#q") || (!typing && filtersActive()))) {
    $("#clear").click();
    $("#q").blur();
  } else if ((ev.key === "Backspace" || (ev.key === "ArrowUp" && ev.metaKey)) && !typing && state.focus !== "/") {
    ev.preventDefault();
    focusOn(parentOf(state.focus));
  }
});

// ---------- status & polling ----------

function renderStatus() {
  const s = state.status;
  const el = $("#status");
  el.classList.toggle("running", s.running);
  const errs = s.errors ? ` · ${fmtNum(s.errors)} unreadable` : "";
  $("#status-text").textContent = s.running
    ? `Scanning · ${fmtNum(s.files)} files · ${fmtBytes(s.bytes)} · ${fmtDuration(s.elapsedMs)}`
    : `${fmtNum(s.files)} files · ${fmtBytes(s.bytes)} · scanned in ${fmtDuration(s.elapsedMs)}${errs}`;
  el.title = s.errors ? "Folders the scanner may not read are skipped. On a Mac, give Docker Desktop Full Disk Access to include them." : "";
  $("#rescan").disabled = s.running;
}

async function poll() {
  clearTimeout(state.timer);
  try {
    const wasRunning = state.status?.running;
    state.status = await api("/api/status");
    renderStatus();
    if (state.status.running || wasRunning) {
      state.tick++;
      await Promise.all([loadMap(), refreshLists(), state.tick % 3 === 1 || !state.status.running ? loadKinds() : null]);
    }
  } catch (e) {
    $("#status-text").textContent = "Server not reachable";
  }
  if (state.status?.running) state.timer = setTimeout(poll, 1000);
}

$("#rescan").addEventListener("click", async () => {
  await fetch("/api/rescan", { method: "POST" });
  state.kids.clear();
  state.expanded.clear();
  state.status = null;
  poll();
});

async function init() {
  state.cats = await api("/api/categories");
  state.catById = Object.fromEntries(state.cats.map((c) => [c.id, c]));
  for (const c of state.cats) for (const e of c.exts || []) state.extCat[e] = c.id;
  const sel = $("#f-kind");
  for (const c of state.cats) sel.add(new Option(c.label, c.id));
  state.status = await api("/api/status");
  renderStatus();
  renderCrumbs();
  renderSortHeader();
  resizeMap();
  await loadKinds();
  await focusOn("/");
  if (state.status.running) poll();
}

init().catch((e) => {
  $("#status-text").textContent = "Could not load: " + e.message;
});
