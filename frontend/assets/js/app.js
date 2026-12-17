import { getPaper,
         signInWithEmail, signUpWithEmail, signInWithGitHub, signOut,
         onAuthStateChange, handleOAuthCallback, getStoredSession } from "./supabase.js?v=20261212b";
import { S2_PAPER_API } from "./config.js?v=20261212b";
import { createDirectionMatcher, createResearchDirections } from "./research-directions.js?v=20261213a";
import { beijingDateKey, createPersonalDashboard, paperPublicationDay, summarizePaperScope } from "./personal-dashboard.js?v=20261213c";
import { createPaperCollection, createPaperShardFetcher } from "./paper-loading.js?v=20261212b";
import { createResearchTrends } from "./research-trends.js?v=20261212g";
import { createResearchMemberships } from "./research-memberships.js?v=20261213b";

const state = {
  mode: "feed",
  source: [],
  year: "",
  paperType: [],
  sortBy: "published_at",
  search: "",
  venue: "",
  hasCode: false,
  month: "",
  favorites: false,
};

// 收藏存储
let favorites = new Set(JSON.parse(localStorage.getItem("paperscope_favs") || "[]"));
function saveFavorites() {
  localStorage.setItem("paperscope_favs", JSON.stringify([...favorites]));
  updateFavCount();
}
function updateFavCount() {
  const el = document.querySelector("#fav-count");
  if (el) el.textContent = favorites.size;
  const el2 = document.querySelector("#fav-modal-count");
  if (el2) el2.textContent = favorites.size;
}

// ── 标签系统 ──────────────────────────────────────────────────────────────
let favTags = JSON.parse(localStorage.getItem("paperscope_tags") || "[]");
// paperTags: { paperId: [tagId, ...] }
let paperTags = JSON.parse(localStorage.getItem("paperscope_paper_tags") || "{}");
let activeTagFilter = null; // null = 全部
let _tagPickerCloseHandler = null;

const TAG_PALETTE = ["#818cf8","#34d399","#fb923c","#f472b6","#60a5fa","#a78bfa","#fbbf24","#f87171","#2dd4bf","#e879f9"];

function saveTags() {
  localStorage.setItem("paperscope_tags", JSON.stringify(favTags));
  localStorage.setItem("paperscope_paper_tags", JSON.stringify(paperTags));
}

function createTag(name, color) {
  const id = "tag_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
  favTags.push({ id, name, color });
  saveTags();
  return id;
}

function deleteTag(tagId) {
  favTags = favTags.filter(t => t.id !== tagId);
  for (const pid in paperTags) {
    paperTags[pid] = paperTags[pid].filter(t => t !== tagId);
    if (!paperTags[pid].length) delete paperTags[pid];
  }
  if (activeTagFilter === tagId) activeTagFilter = null;
  saveTags();
}

function togglePaperTag(paperId, tagId) {
  if (!paperTags[paperId]) paperTags[paperId] = [];
  const idx = paperTags[paperId].indexOf(tagId);
  if (idx >= 0) {
    paperTags[paperId].splice(idx, 1);
    if (!paperTags[paperId].length) delete paperTags[paperId];
  } else {
    paperTags[paperId].push(tagId);
  }
  saveTags();
}

function getTagsForPaper(paperId) {
  return (paperTags[paperId] || []).map(tid => favTags.find(t => t.id === tid)).filter(Boolean);
}

/** 渲染左侧标签侧栏 */
function renderTagSidebar(showCreateForm = false, selectedColor = TAG_PALETTE[0]) {
  const sidebar = $("#fav-tag-sidebar");
  // 统计每个标签下的论文数
  const counts = {};
  favTags.forEach(t => { counts[t.id] = 0; });
  Object.values(paperTags).forEach(tids => tids.forEach(tid => {
    if (counts[tid] !== undefined) counts[tid]++;
  }));

  const allCount = favorites.size;
  const tagItems = favTags.map(t => `
    <div class="fav-tag-item${activeTagFilter === t.id ? " active" : ""}" data-tag-id="${t.id}">
      <span class="fav-tag-dot" style="background:${t.color}"></span>
      <span class="fav-tag-name" title="${esc(t.name)}">${esc(t.name)}</span>
      <span class="fav-tag-count">${counts[t.id] || 0}</span>
      <button class="fav-tag-del" data-del-tag="${t.id}" title="Delete tag">✕</button>
    </div>`).join("");

  const createFormHtml = showCreateForm ? `
    <div class="fav-tag-create-form" id="fav-tag-create-form">
      <input type="text" id="fav-tag-name-input" placeholder="${t('tagNamePlaceholder')}" maxlength="20" autocomplete="off">
      <div class="fav-tag-color-row" id="fav-tag-color-row">
        ${TAG_PALETTE.map(c => `<span class="fav-tag-color-swatch${c === selectedColor ? " selected" : ""}" data-color="${c}" style="background:${c}"></span>`).join("")}
      </div>
      <div class="fav-tag-create-actions">
        <button class="fav-tag-create-confirm" id="fav-tag-create-confirm">${t('confirmTag')}</button>
        <button class="fav-tag-create-cancel" id="fav-tag-create-cancel">${t('cancelTag')}</button>
      </div>
    </div>` : `<button class="fav-tag-new-btn" id="fav-tag-new-btn">${t('addNewTag')}</button>`;

  sidebar.innerHTML = `
    <div class="fav-tag-sidebar-title">Tags</div>
    <div class="fav-tag-item${activeTagFilter === null ? " active" : ""}" data-tag-id="__all__">
      <span class="fav-tag-dot" style="background:var(--text-muted)"></span>
      <span class="fav-tag-name">${t('allFavorites')}</span>
      <span class="fav-tag-count">${allCount}</span>
    </div>
    ${tagItems}
    ${createFormHtml}
  `;

  // 绑定事件
  sidebar.querySelectorAll(".fav-tag-item").forEach(el => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".fav-tag-del")) return;
      const tid = el.dataset.tagId;
      activeTagFilter = (tid === "__all__") ? null : tid;
      renderFavModalBody();
      renderTagSidebar();
    });
  });

  sidebar.querySelectorAll(".fav-tag-del").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const tid = btn.dataset.delTag;
      const tag = favTags.find(t => t.id === tid);
      if (!tag) return;
      if (!confirm(t('deleteTagConfirm').replace('{name}', tag.name))) return;
      deleteTag(tid);
      renderFavModalBody();
      renderTagSidebar();
    });
  });

  const newBtn = sidebar.querySelector("#fav-tag-new-btn");
  if (newBtn) {
    newBtn.addEventListener("click", () => renderTagSidebar(true));
  }

  // 颜色选择
  let _currentColor = selectedColor;
  sidebar.querySelectorAll(".fav-tag-color-swatch").forEach(swatch => {
    swatch.addEventListener("click", () => {
      _currentColor = swatch.dataset.color;
      sidebar.querySelectorAll(".fav-tag-color-swatch").forEach(s => s.classList.toggle("selected", s.dataset.color === _currentColor));
    });
  });

  const confirmBtn = sidebar.querySelector("#fav-tag-create-confirm");
  const cancelBtn  = sidebar.querySelector("#fav-tag-create-cancel");
  const nameInput  = sidebar.querySelector("#fav-tag-name-input");
  if (confirmBtn) {
    confirmBtn.addEventListener("click", () => {
      const name = (nameInput?.value || "").trim();
      if (!name) { nameInput?.focus(); return; }
      createTag(name, _currentColor);
      renderTagSidebar(false);
      renderFavModalBody();
    });
  }
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => renderTagSidebar(false));
  }
  if (nameInput) {
    nameInput.focus();
    nameInput.addEventListener("keydown", e => {
      if (e.key === "Enter") confirmBtn?.click();
      if (e.key === "Escape") cancelBtn?.click();
    });
  }
}

/** 渲染右侧论文列表（含标签 chips） */
function renderFavModalBody() {
  const body = $("#fav-modal-body");
  if (!favorites.size) {
    body.innerHTML = `<div class="loading">${t('noFavorites')}</div>`;
    return;
  }
  // 获取所有收藏论文（从缓存）
  const allCached = [...allFeedCached(), ...allCuratedCached()];
  const seen = new Set();
  const allFav = [...favorites].map(id => {
    const found = allCached.find(p => p.id === id);
    return found;
  }).filter(p => p && !seen.has(p.id) && seen.add(p.id)).map(normalizePaper);

  // 按标签过滤
  const items = activeTagFilter
    ? allFav.filter(p => (paperTags[p.id] || []).includes(activeTagFilter))
    : allFav;

  if (!items.length) {
    const tagName = activeTagFilter ? (favTags.find(t => t.id === activeTagFilter)?.name || "") : "";
    body.innerHTML = `<div class="loading">${activeTagFilter ? `No favorites under tag "${esc(tagName)}".` : t('favNotLoaded')}</div>`;
    return;
  }

  body.innerHTML = items.map(p => {
    const cardHtml = paperCard(p);
    const tags = getTagsForPaper(p.id);
    const tagChips = tags.map(t => `
      <span class="paper-tag-chip" style="background:color-mix(in srgb,${t.color} 18%,transparent);color:${t.color};border:1px solid color-mix(in srgb,${t.color} 35%,transparent)">
        <span class="fav-tag-dot" style="background:${t.color};width:6px;height:6px"></span>
        ${esc(t.name)}
        <button class="paper-tag-chip-del" data-paper-id="${p.id}" data-tag-id="${t.id}" title="移除标签">✕</button>
      </span>`).join("");
    const addBtn = `<button class="paper-tag-add-btn" data-paper-id="${p.id}" title="添加标签">＋ 标签</button>`;
    const chipsRow = `<div class="paper-tag-chips" data-paper-id="${p.id}">${tagChips}${addBtn}</div>`;
    // 把 chips row 插入到卡片末尾（替换 </article> 前插入）
    return cardHtml.replace(/<\/article>\s*$/, chipsRow + "</article>");
  }).join("");

  // 卡片点击打开详情
  body.querySelectorAll(".paper-card").forEach(el => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".fav-btn") || e.target.closest(".paper-tag-chips")) return;
      const modal = $("#fav-modal");
      modal.hidden = true; modal.style.display = "none";
      openDetail(el.dataset.id);
    });
  });

  // 收藏按钮（取消收藏）
  body.querySelectorAll(".fav-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.fav;
      favorites.delete(id);
      saveFavorites();
      renderTagSidebar();
      renderFavModalBody();
      reload();
    });
  });

  // 移除标签 chip
  body.querySelectorAll(".paper-tag-chip-del").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePaperTag(btn.dataset.paperId, btn.dataset.tagId);
      renderTagSidebar();
      renderFavModalBody();
    });
  });

  // 添加标签按钮 → 弹出 tag picker
  body.querySelectorAll(".paper-tag-add-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openTagPicker(btn.dataset.paperId, btn, { inFavModal: true });
    });
  });
}

/** 浮动标签选择气泡 */
/**
 * 通用标签选择气泡
 * @param {string} paperId
 * @param {HTMLElement} anchorEl  气泡定位锚点
 * @param {object} opts
 *   opts.inFavModal  {boolean}  是否在收藏弹窗内（影响关闭后的刷新行为）
 *   opts.onDone      {Function} 选择/跳过后的回调
 */
function openTagPicker(paperId, anchorEl, opts = {}) {
  closeTagPicker();

  const assigned = paperTags[paperId] || [];
  const popup = document.createElement("div");
  popup.className = "tag-picker-popup";
  popup.id = "tag-picker-popup";

  const tagRows = favTags.map(t => `
    <div class="tag-picker-item" data-tag-id="${t.id}">
      <span class="fav-tag-dot" style="background:${t.color}"></span>
      <span>${esc(t.name)}</span>
      ${assigned.includes(t.id) ? `<span class="tag-picker-check">✓</span>` : ""}
    </div>`).join("");

  const emptyHint = !favTags.length
    ? `<div class="tag-picker-empty">${t('noTagsYet')}</div>` : "";

  const skipRow = !opts.inFavModal
    ? `<div class="tag-picker-item tag-picker-skip" id="tag-picker-skip-btn" style="border-top:1px solid var(--border);margin-top:.3rem;padding-top:.35rem;color:var(--text-muted)">${t('skipTag')}</div>`
    : "";

  popup.innerHTML = emptyHint + tagRows +
    `<div class="tag-picker-item tag-picker-new" id="tag-picker-new-btn" style="border-top:1px solid var(--border);margin-top:.3rem;padding-top:.35rem;color:var(--accent)">${t('addNewTag')}</div>` +
    skipRow;

  document.body.appendChild(popup);

  // 定位气泡
  const rect = anchorEl.getBoundingClientRect();
  const popupW = 172;
  let left = rect.left;
  if (left + popupW > window.innerWidth - 10) left = window.innerWidth - popupW - 10;
  if (left < 10) left = 10;
  let top = rect.bottom + 6;
  // 若超出屏幕底部，改为向上弹出
  if (top + 160 > window.innerHeight - 10) top = rect.top - 160;
  popup.style.top = top + "px";
  popup.style.left = left + "px";

  const done = (tagId) => {
    closeTagPicker();
    if (opts.inFavModal) { renderTagSidebar(); renderFavModalBody(); }
    opts.onDone?.(tagId);
  };

  popup.querySelectorAll(".tag-picker-item[data-tag-id]").forEach(item => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePaperTag(paperId, item.dataset.tagId);
      done(item.dataset.tagId);
    });
  });

  popup.querySelector("#tag-picker-new-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeTagPicker();
    if (opts.inFavModal) {
      renderTagSidebar(true);
    } else {
      // 在主列表中：打开收藏弹窗并进入新建标签状态
      openFavModal();
      renderTagSidebar(true);
    }
  });

  popup.querySelector("#tag-picker-skip-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    done(null);
  });

  // 点击外部关闭
  setTimeout(() => {
    _tagPickerCloseHandler = (e) => {
      if (!popup.contains(e.target)) {
        closeTagPicker();
        opts.onDone?.(null);
      }
    };
    document.addEventListener("click", _tagPickerCloseHandler, { once: false });
  }, 10);
}

/**
 * 收藏一篇论文并立即弹出标签选择气泡
 * @param {string} paperId
 * @param {HTMLElement} btnEl  ☆ 按钮元素（用于定位气泡）
 * @param {Function} onFaved   收藏成功后更新 UI 的回调 (btn, id) => void
 */
function addToFavWithTagPicker(paperId, btnEl, onFaved) {
  favorites.add(paperId);
  saveFavorites();
  onFaved?.(btnEl, paperId);
  openTagPicker(paperId, btnEl, {
    inFavModal: false,
    onDone: () => { /* 标签已选或跳过，不需额外操作 */ }
  });
}

function closeTagPicker() {
  const existing = document.getElementById("tag-picker-popup");
  if (existing) existing.remove();
  if (_tagPickerCloseHandler) {
    document.removeEventListener("click", _tagPickerCloseHandler);
    _tagPickerCloseHandler = null;
  }
}

// 可用年份（由 meta.json 决定；初始值从 2023 动态生成到当前年份）
const _currentYear = new Date().getFullYear();
const _START_YEAR = 2023;
let availableYears = Array.from({ length: _currentYear - _START_YEAR + 1 }, (_, i) => _START_YEAR + i);

// ====== 数据 JSON 缓存破坏 ======
// 所有 data/*.json fetch 走 dataUrl(path) 拼上 ?v=<meta.last_updated>
// meta.json 自己用 ?_=Date.now() 始终拿最新一份(只有几十字节)
// 数据变更时 last_updated 改 → 所有年份 JSON 自动跳缓存
let __dataVersion = null;       // 从 meta.json 解出来的版本字符串
let __dataVersionResolved = null; // promise,只 fetch 一次
function _ensureDataVersion() {
  if (__dataVersion !== null) return Promise.resolve(__dataVersion);
  if (__dataVersionResolved) return __dataVersionResolved;
  __dataVersionResolved = fetch("data/meta.json?_=" + Date.now())
    .then(r => r.ok ? r.json() : null)
    .then(m => { __dataVersion = (m && m.last_updated) || "0"; return __dataVersion; })
    .catch(() => { __dataVersion = "0"; return __dataVersion; });
  return __dataVersionResolved;
}
async function dataUrl(path) {
  const filename = path.startsWith("data/") ? path.slice(5) : "";
  const indexedVersion = (await loadPaperIndex())?.revisions?.[filename];
  const v = indexedVersion || await _ensureDataVersion();
  return `${path}?v=${encodeURIComponent(v)}`;
}
async function fetchData(path, opts) {
  const u = await dataUrl(path);
  return fetch(u, opts);
}

// 静态 arxiv 数据 (速览模式)
// 优先加载最近 2 年并立即返回，旧年份后台补全后回调触发重渲染
let paperIndexRequest;
const paperPreviewCache = new Map();

function loadPaperIndex() {
  if (!paperIndexRequest) {
    paperIndexRequest = fetch("data/paper_index.json", { cache: "no-cache", signal: AbortSignal.timeout(10000) })
      .then(response => response.ok ? response.json() : null)
      .then(index => index?.version === 1 ? index : null)
      .catch(() => null);
  }
  return paperIndexRequest;
}

function _normalizeId(id) {
  // "2406.14806v1" → "2406.14806"；其他格式（arxiv:xxx, s2:xxx 等）不变
  return id ? String(id).replace(/v\d+$/, "") : id;
}

function _versionOf(id) {
  // 无版本后缀（canonical）= Infinity（最新）；"v4" → 4；"v1" → 1
  const m = String(id).match(/v(\d+)$/);
  return m ? parseInt(m[1], 10) : Infinity;
}

function _dedupeById(arr) {
  // 第一遍：每个归一化 id 只保留版本号最高的那条
  const best = new Map();
  for (const p of arr) {
    if (!p || !p.id) continue;
    const key = _normalizeId(p.id);
    const cur = best.get(key);
    if (!cur || _versionOf(p.id) > _versionOf(cur.id)) best.set(key, p);
  }
  // 第二遍：按原始顺序输出，每个 key 只取 best 中选中的那条
  // 注意：必须先判断是否是 best，再加入 seen，否则低版本条目会先占位导致高版本被跳过
  const seen = new Set();
  return arr.filter(p => {
    if (!p || !p.id) return false;
    const key = _normalizeId(p.id);
    if (seen.has(key)) return false;
    if (best.get(key) !== p) return false; // 不是最佳版本，跳过但不占 seen
    seen.add(key);
    return true;
  });
}

function newShardFetcher() {
  return createPaperShardFetcher(path => fetchData(path, { signal: AbortSignal.timeout(30000) }));
}
let fetchPaperShard = newShardFetcher();
const yearlyOrder = () => [...availableYears].sort((a, b) => b - a);

function planPaperYears(years, pathsForYear) {
  const groups = [];
  for (const year of years) {
    const paths = pathsForYear(year);
    for (let offset = 0; offset < paths.length; offset += 4) {
      groups.push({ label: year, paths: paths.slice(offset, offset + 4) });
    }
  }
  return groups;
}

const feedCollections = new Map();
function getFeedCollection(year = "") {
  if (!feedCollections.has(year)) {
    feedCollections.set(year, createPaperCollection({
      plan: async () => {
        const index = await loadPaperIndex();
        const years = index?.feed
          ? Object.keys(index.feed).sort((a, b) => Number(b) - Number(a))
          : yearlyOrder();
        return planPaperYears(year ? years.filter(y => String(y) === year) : years,
          y => [`data/${index?.feed?.[y] || `papers_${y}.json`}`]);
      },
      fetchShard: fetchPaperShard,
      merge: (current, added) => {
        return _dedupeById([...current, ...added.filter(p => p?.id).map(normalizePaper)]);
      },
    }));
  }
  return feedCollections.get(year);
}

function allFeedCached() {
  return [
    ...[...feedCollections.values()].flatMap(collection => collection.getState().rows),
    ...(paperPreviewCache.get("feed:recent") || []),
    ...(paperPreviewCache.get("feed") || []),
  ];
}

async function loadPaperPreview(key) {
  if (paperPreviewCache.has(key)) return paperPreviewCache.get(key);
  const index = await loadPaperIndex();
  const filename = index?.previews?.[key];
  if (!filename) return null;
  try {
    const fetcher = fetchPaperShard;
    const papers = await fetcher("data/" + filename);
    if (fetcher !== fetchPaperShard) return null;
    const normalize = key.startsWith("feed") ? normalizePaper : normalizeCurated;
    const rows = _dedupeById(papers.filter(p => p?.id).map(normalize));
    paperPreviewCache.set(key, rows);
    return rows;
  } catch (error) {
    console.warn("Could not load paper preview", error);
    return null;
  }
}

const curatedCollections = new Map();
let curatedManifestRequest;

function allCuratedCached() {
  return [
    ...[...curatedCollections.values()].flatMap(collection => collection.getState().rows),
    ...[...paperPreviewCache].flatMap(([key, rows]) => key.startsWith("curated:") ? rows : []),
  ];
}

function loadCuratedManifest() {
  if (!curatedManifestRequest) {
    curatedManifestRequest = fetchData("data/papers_curated_manifest.json").then(async response => {
      if (!response.ok) throw new Error(`Curated manifest: ${response.status}`);
      const manifest = await response.json();
      if (!manifest || Array.isArray(manifest) || typeof manifest !== "object") {
        throw new Error("Invalid curated manifest");
      }
      return manifest;
    }).catch(error => {
      curatedManifestRequest = null;
      throw error;
    });
  }
  return curatedManifestRequest;
}

function getCuratedCollection(year = "") {
  if (!curatedCollections.has(year)) {
    curatedCollections.set(year, createPaperCollection({
      plan: async () => {
        const manifest = await loadCuratedManifest();
        const domains = Object.keys(manifest);
        const years = [...new Set(domains.flatMap(d => Object.keys(manifest[d] || {})))]
          .filter(y => !year || y === year).sort((a, b) => Number(b) - Number(a));
        return planPaperYears(years, y => domains.flatMap(d =>
          (manifest[d]?.[y] || []).map(month => ({ domain: d, month })))
          .sort((a, b) => Number(b.month) - Number(a.month))
          .map(({ domain: d, month }) =>
            `data/papers_curated_${d}_${y}_${String(month).padStart(2, "0")}.json`));
      },
      fetchShard: fetchPaperShard,
      merge: (current, added) => _dedupeById([...current, ...added.filter(p => p?.id).map(normalizeCurated)]),
    }));
  }
  return curatedCollections.get(year);
}

function normalizeCurated(p) {
  return {
    ...p,
    _domains: p._domains || [],
    _tasks:   p._tasks   || [],
    has_code: p.has_code === true || !!(p.code),
    authors:  (p.authors || []).map(a => typeof a === "string" ? a : (a.name || "")),
    _isCurated: true,
  };
}

const $ = (sel) => document.querySelector(sel);

// ========== 精选模式 UI 切换 ==========
function setCuratedMode(on) {
  document.body.classList.toggle("mode-curated", on);
  if (on) {
    state.year = "";   // 切换到精选时重置年份，由 venue picker 控制
    state.sortBy = "published_at";
    $("#sort-by").value = "published_at";
    // 同步 vp-year-row 高亮到"全部"
    document.querySelectorAll(".vpy-btn").forEach(b =>
      b.classList.toggle("active", b.dataset.year === ""));
    void renderVenuePicker();
  } else {
    state.year = "";
    state.venue = "";
    state.sortBy = "published_at";
    $("#filter-year").value = "";
    $("#sort-by").value = "published_at";
    $("#filter-venue").innerHTML = `<option value="">${t('allVenues')}</option>`;
  }
}

// 同一 venue 可能属于多个后台来源，页面只展示一个入口。
let venueCatalogRequest;
function loadVenueGroups() {
  if (!venueCatalogRequest) {
    venueCatalogRequest = fetchData("data/venues_by_domain.json")
      .then(response => {
        if (!response.ok) throw new Error("Venue catalog unavailable");
        return response.json();
      })
      .then(catalog => {
        const groups = new Map();
        const seen = new Set();
        for (const domainGroups of Object.values(catalog)) {
          for (const group of domainGroups) {
            if (!groups.has(group.category)) groups.set(group.category, []);
            for (const venue of group.venues) {
              if (seen.has(venue)) continue;
              seen.add(venue);
              groups.get(group.category).push(venue);
            }
          }
        }
        return [...groups].filter(([, venues]) => venues.length);
      })
      .catch(error => {
        venueCatalogRequest = null;
        console.warn("Could not load venues", error);
        return [];
      });
  }
  return venueCatalogRequest;
}

async function renderVenuePicker() {
  const body = $("#venue-picker-body");
  const [groups, index] = await Promise.all([loadVenueGroups(), loadPaperIndex()]);
  if (state.mode !== "curated") return;

  const counts = index?.venue_counts?.all || {};
  body.innerHTML = groups.map(([category, venues], i) => {
    const groupId = `vpc-group-${i}`;
    const open = venues.includes(state.venue) || i === 0;
    const chips = venues.map(venue => {
      const count = counts[venue] || 0;
      const active = state.venue === venue ? "active" : "";
      return `<button type="button" class="vpc-chip ${active} ${count ? "has-papers" : ""}" data-venue="${esc(venue)}">${esc(venue)}${count ? `<span class="vpc-cnt">${count}</span>` : ""}</button>`;
    }).join("");
    return `<div class="vpc-group">
      <button type="button" class="vpc-category-toggle ${open ? "open" : ""}" data-target="${groupId}">
        <span>${esc(tVenueCategory(category))}</span>
        <span class="vpc-toggle-icon">${open ? "▲" : "▼"}</span>
      </button>
      <div class="vpc-chips ${open ? "" : "collapsed"}" id="${groupId}">${chips}</div>
    </div>`;
  }).join("") || `<div class="loading">${t("noData")}</div>`;
  const select = $("#filter-venue");
  const options = [new Option(t("allVenues"), "")];
  for (const [, venues] of groups) for (const venue of venues) options.push(new Option(venue, venue));
  select.replaceChildren(...options);
  select.value = state.venue;
}

// ========== 渲染论文列表 ==========
function showLoadingMoreBanner(year) {
  // 当前不在论文 mode（Trending / Deadlines），不要插入 banner —— 防止
  // 用户切走后老 reload 的 await 回来时还往视图里塞东西
  if (state.mode === "trending" || state.mode === "deadlines") return;
  removeLoadingMoreBanner();
  const el = document.createElement("div");
  el.id = "loading-more-banner";
  el.className = "loading-more-banner";
  el.textContent = _loadingBannerText(year);
  $("#paper-list").after(el);
}
function _loadingBannerText(year) {
  return year
    ? (currentLang === "zh" ? `⏳ 正在加载 ${year} 年数据…` : `⏳ Loading ${year} papers…`)
    : (currentLang === "zh" ? "⏳ 正在加载更多年份数据…" : "⏳ Loading older papers…");
}
function removeLoadingMoreBanner() {
  document.getElementById("loading-more-banner")?.remove();
}

// ====== 分页：Feed/Curated 共用，每页 PAPER_PAGE_SIZE 条 ======
let paperPage = 0;
const PAPER_PAGE_SIZE = 30;
let _paperListFull = []; // 当前已过滤的完整列表（不含切片）
let paperLoadStatus = "ready";

function render(papers) {
  // 同 banner 的 race guard：当前不在论文 mode 时丢弃 render，避免老 reload
  // await 回来时往隐藏的 #paper-list / #paper-pagination 里塞内容
  if (state.mode === "trending" || state.mode === "deadlines") return;
  _paperListFull = _dedupeById(papers);
  const totalPages = Math.max(1, Math.ceil(_paperListFull.length / PAPER_PAGE_SIZE));
  if (paperPage >= totalPages) paperPage = totalPages - 1;
  if (paperPage < 0) paperPage = 0;
  renderPaperPage();
}

function renderPaperPage() {
  const list = $("#paper-list");
  const pagination = $("#paper-pagination");
  if (!_paperListFull.length) {
    const message = paperLoadStatus === "loading"
      ? (currentLang === "zh" ? "正在加载论文…" : "Loading papers…")
      : paperLoadStatus === "partial"
        ? (currentLang === "zh" ? "已加载的论文暂无匹配。" : "No matches in the papers loaded so far.")
        : paperLoadStatus === "classifying" ? t("aiNoMatchesYet") : t("noPapers");
    list.innerHTML = `<div class="loading">${message}</div>`;
    if (pagination) pagination.innerHTML = "";
    return;
  }
  const total = _paperListFull.length;
  const totalPages = Math.ceil(total / PAPER_PAGE_SIZE);
  const slice = _paperListFull.slice(paperPage * PAPER_PAGE_SIZE,
                                     (paperPage + 1) * PAPER_PAGE_SIZE);
  list.innerHTML = slice.map(paperCard).join("");
  list.querySelectorAll(".paper-card").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".fav-btn")) return;
      openDetail(el.dataset.id);
    });
  });
  list.querySelectorAll(".fav-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.fav;
      if (favorites.has(id)) {
        favorites.delete(id);
        btn.classList.remove("active"); btn.textContent = "☆";
        saveFavorites();
        if (state.favorites) reload();
      } else {
        addToFavWithTagPicker(id, btn, (b) => {
          b.classList.add("active"); b.textContent = "★";
          if (state.favorites) reload();
        });
      }
    });
  });
  renderPaperPagination(total, totalPages);
}

function renderPaperPagination(total, totalPages) {
  const pagination = $("#paper-pagination");
  if (!pagination) return;
  if (totalPages <= 1) { pagination.innerHTML = ""; return; }

  const goTo = p => {
    paperPage = p;
    renderPaperPage();
    $("#paper-list").scrollIntoView({behavior: "smooth", block: "start"});
  };

  // 总页数小：全显示；大：首/末/当前 ±1 + 省略号
  const MAX_BTNS = 7;
  let pages;
  if (totalPages <= MAX_BTNS) {
    pages = Array.from({length: totalPages}, (_, i) => i);
  } else {
    const set = new Set(
      [0, totalPages - 1, paperPage, paperPage - 1, paperPage + 1]
        .filter(p => p >= 0 && p < totalPages)
    );
    pages = [...set].sort((a, b) => a - b);
  }

  let html = `<button class="paper-pg-btn" ${paperPage===0?"disabled":""} data-p="${paperPage-1}">&#8592;</button>`;
  let prev = -1;
  for (const p of pages) {
    if (prev !== -1 && p > prev + 1) html += `<span class="paper-pg-ellipsis">…</span>`;
    html += `<button class="paper-pg-btn${p===paperPage?" active":""}" data-p="${p}">${p+1}</button>`;
    prev = p;
  }
  html += `<button class="paper-pg-btn" ${paperPage>=totalPages-1?"disabled":""} data-p="${paperPage+1}">&#8594;</button>`;
  html += currentLang === "en"
    ? `<span class="paper-pg-total">${total} total · page ${paperPage+1}/${totalPages}</span>`
    : `<span class="paper-pg-total">共 ${total} 篇 · ${paperPage+1}/${totalPages} 页</span>`;

  // 直接跳转：输入页码 + 回车 / Go
  const jumpLabel = currentLang === "en" ? "Go to" : "跳转";
  const goText = currentLang === "en" ? "Go" : "跳转";
  html += `
    <span class="paper-pg-jump">
      <label class="paper-pg-jump-label">${jumpLabel}</label>
      <input class="paper-pg-input" type="number" min="1" max="${totalPages}"
             inputmode="numeric" placeholder="${paperPage+1}" aria-label="${jumpLabel}">
      <button class="paper-pg-btn paper-pg-go">${goText}</button>
    </span>`;

  pagination.innerHTML = html;
  pagination.querySelectorAll(".paper-pg-btn[data-p]").forEach(btn => {
    if (!btn.disabled) btn.addEventListener("click", () => goTo(+btn.dataset.p));
  });

  const input = pagination.querySelector(".paper-pg-input");
  const goBtn = pagination.querySelector(".paper-pg-go");
  const tryJump = () => {
    const raw = parseInt(input.value, 10);
    if (!Number.isFinite(raw)) return;
    // 用户输入 1-based，内部 0-based；clamp 到合法范围
    const target = Math.min(totalPages, Math.max(1, raw)) - 1;
    if (target === paperPage) { input.value = ""; return; }
    goTo(target);
  };
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); tryJump(); }
  });
  goBtn.addEventListener("click", tryJump);
}

function normalizePaper(p) {
  const type = p.type || p.paper_type || "";
  const authors = (p.authors || []).map(a => typeof a === "string" ? a : (a.name || ""));
  const hasCode = p.has_code === true || (p.code_links && p.code_links.length > 0) || !!p.code;
  const codeUrl = p.code || (p.code_links && p.code_links[0]) || "";
  const pdfUrl = p.pdf_url || p.open_access_pdf || "";
  const arxivUrl = p.arxiv_url || "";
  const dateStr = p.published || p.published_at || "";
  const month = p.month || (dateStr ? Number(dateStr.slice(5, 7)) : null);
  const abs = p.abstract || p.abstract_short || p.abstract_excerpt || "";
  return { ...p, _n: { type, authors, hasCode, codeUrl, pdfUrl, arxivUrl, month, abs, dateStr } };
}

function paperCard(p) {
  const n = p._n || normalizePaper(p)._n;
  const tierCls = (p.venue_tier || "").toLowerCase().replace(/[\s·]/g, "-");
  const authorStr = n.authors.slice(0, 3).join(", ");
  const moreAuthors = n.authors.length > 3 ? ` · +${n.authors.length - 3}` : "";
  const cite = p.citation_count > 0 ? `<span class="citation">📊 ${p.citation_count}</span>` : "";
  const absHtml = n.abs ? `<p class="paper-abstract">${esc(n.abs)}</p>` : "";

  const typeBadge = n.type ? `<span class="paper-type ${esc(n.type)}">${esc(n.type)}</span>` : "";
  const fav = favorites.has(p.id);
  const semantic = selectedSemanticMembership();
  const matchingKeyword = semantic ? null : researchDirections.keywordFor(p);
  const matchLabel = semantic?.isPreliminary?.(p)
    ? (currentLang === "zh" ? "初筛相关 · 待复核" : "Preliminary match · Pending review")
    : t("aiDirectionMatch");
  const relevance = semantic?.matches(p) ? matchLabel
    : matchingKeyword ? `${researchDirections.matchLabel()} · ${esc(matchingKeyword)}` : "";

  return `<article class="paper-card" data-id="${esc(p.id)}">
    <button class="fav-btn${fav ? " active" : ""}" data-fav="${p.id}" title="收藏">${fav ? "★" : "☆"}</button>
    ${typeBadge ? `<div class="paper-domains">${typeBadge}</div>` : ""}
    <h3 class="paper-title">${esc(p.title)}</h3>
    ${relevance ? `<p class="direction-match">${relevance}</p>` : ""}
    <div class="paper-meta">
      ${p.venue ? `<span class="venue-badge tier-${tierCls}">${esc(p.venue)}</span>` : ""}
      ${n.dateStr ? `<span class="paper-date" title="发表日期">📅 ${esc(n.dateStr.slice(0, 10))}</span>` : (p.year ? `<span>${p.year}</span>` : "")}
      ${cite}
      ${n.pdfUrl ? `<a class="meta-link" href="${esc(n.pdfUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="开放获取 PDF">🔓 PDF</a>` : ""}
      ${n.hasCode && n.codeUrl ? `<a class="meta-link code-link" href="${esc(n.codeUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="开源代码">💻 Code</a>` : (n.hasCode ? `<span title="有开源代码">💻</span>` : "")}
    </div>
    <div class="paper-authors">${esc(authorStr)}${moreAuthors}</div>
    ${absHtml}
  </article>`;
}

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, (c) =>
    ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}

// ========== 详情面板 ==========
async function openDetail(id) {
  const panel = $("#detail-panel");
  const body = panel.querySelector(".detail-body");
  $(".layout").classList.add("has-detail");
  panel.hidden = false;
  requestAnimationFrame(() => {
    panel.classList.add("active");
    // Show mobile back button (outside panel so position:fixed works)
    const btn = $("#detail-close");
    if (btn && window.innerWidth <= 900) btn.style.display = "flex";
  });
  body.innerHTML = `<div class="loading">${t('loadingDetail')}</div>`;

  let paper = null;
  // 先在本地缓存查找（速览模式）
  if (state.mode === "feed") {
    paper = _paperListFull.find(x => x.id === id) || allFeedCached().find(x => x.id === id) || null;
    if (paper) paper = normalizePaper(paper);
  }
  // 精选模式：从精选缓存查找（_curatedCache 按 domain 分键，这里跨所有已加载领域找）
  if (!paper && state.mode === "curated") {
    const raw = _paperListFull.find(x => x.id === id) || allCuratedCached().find(x => x.id === id) || null;
    if (raw) paper = normalizePaper(raw);
  }
  // 兜底：尝试 Supabase（feed 模式且本地未命中）
  if (!paper && state.mode !== "curated") paper = await getPaper(id);
  if (!paper) { body.innerHTML = t('paperNotFound'); return; }
  const n = paper._n || normalizePaper(paper)._n;
  const fullAbstract0 = paper.abstract || paper.abstract_excerpt || n.abs || "";
  const authorsStr = n.authors.join(", ");

  let refs = null, cites = null, fullAbstract = fullAbstract0;
  if (paper.source === "s2") {
    try {
      const s2 = await fetch(`${S2_PAPER_API}/${paper.source_id}?fields=abstract,references.paperId,references.title,references.citationCount,citations.paperId,citations.title,citations.citationCount`).then(r => r.json());
      fullAbstract = s2.abstract || fullAbstract;
      refs = (s2.references || []).slice(0, 5);
      cites = (s2.citations || []).slice(0, 5);
    } catch {}
  }

  // AI 解读 section — 按 UI 语言取对应字段，若该语言版本缺失则退回到另一语言
  const summaryZh = (paper.summary_zh || "").trim();
  const summaryEn = (paper.summary_en || "").trim();
  const insightsZh = Array.isArray(paper.insights) ? paper.insights.filter(x => (x || "").trim()) : [];
  const insightsEn = Array.isArray(paper.insights_en) ? paper.insights_en.filter(x => (x || "").trim()) : [];
  const useEn = currentLang === "en";
  const summaryPrimary = useEn ? (summaryEn || summaryZh) : (summaryZh || summaryEn);
  const insightsPrimary = useEn
    ? (insightsEn.length ? insightsEn : insightsZh)
    : (insightsZh.length ? insightsZh : insightsEn);
  // 如果用户语言没有但只有另一语言，提示一下
  const fallbackHint = useEn
    ? (summaryEn ? "" : (summaryZh ? " <span class='ai-fallback-hint'>(EN not yet available — showing 中文)</span>" : ""))
    : (summaryZh ? "" : (summaryEn ? " <span class='ai-fallback-hint'>(中文暂未生成 — 显示 EN)</span>" : ""));
  const aiTitle = useEn ? "🤖 AI Summary" : "🤖 AI 中文解读";
  const aiPlaceholder = useEn
    ? "No pre-generated summary yet."
    : "暂无预生成解读。";
  const ondemandLabel = useEn ? "Generate on-demand (soon)" : "实时生成（即将上线）";

  let aiBlock = "";
  if (summaryPrimary || insightsPrimary.length) {
    aiBlock = `
      <div class="ai-explain">
        <h4>${aiTitle}${fallbackHint}</h4>
        ${summaryPrimary ? `<p class="ai-summary">${esc(summaryPrimary)}</p>` : ""}
        ${insightsPrimary.length ? `<ul class="ai-insights">${insightsPrimary.map(s => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
      </div>`;
  } else {
    aiBlock = `
      <div class="ai-explain ai-empty">
        <h4>${aiTitle}</h4>
        <p class="ai-placeholder">${aiPlaceholder}<button class="ai-ondemand-btn" data-id="${paper.id}" disabled>${ondemandLabel}</button></p>
      </div>`;
  }

  body.innerHTML = `
    <h2>${esc(paper.title)}</h2>
    <p><strong>${esc(paper.venue || "")}</strong> · ${paper.year || ""} ${paper.citation_count ? `· 📊 ${paper.citation_count} citations` : ""}</p>
    ${n.pdfUrl ? `<p><a href="${n.pdfUrl}" target="_blank">${t('openPDF')}</a></p>` : ""}
    ${n.arxivUrl ? `<p><a href="${n.arxivUrl}" target="_blank">${t('arxivSource')}</a></p>` : ""}
    ${n.codeUrl ? `<p><a href="${n.codeUrl}" target="_blank">💻 Code</a></p>` : ""}
    ${aiBlock}
    <h4>${t('abstract')}</h4>
    <p>${esc(fullAbstract)}</p>
    <h4>${t('authors')}</h4>
    <p>${esc(authorsStr)}</p>
    ${refs?.length ? `<h4>References</h4><ul class="refs-list">${refs.map(r => `<li>${esc(r.title)} · ${r.citationCount || 0} citations</li>`).join("")}</ul>` : ""}
    ${cites?.length ? `<h4>Citing Papers</h4><ul class="refs-list">${cites.map(r => `<li>${esc(r.title)} · ${r.citationCount || 0} citations</li>`).join("")}</ul>` : ""}
  `;
}

// ========== 仪表盘 (速览模式) ==========
function renderYearControls(years) {
  // 侧栏年份下拉
  const sel = document.getElementById("filter-year");
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = `<option value="">${t('all')}</option>` +
      [...years].reverse().map(y => `<option value="${y}"${cur == y ? " selected" : ""}>${y}</option>`).join("");
  }
  // 精选年份按钮行
  const row = document.getElementById("vp-year-row");
  if (row) {
    const curYear = state.year;
    const btns = [...years].reverse().map(y =>
      `<button class="vpy-btn${curYear == y ? " active" : ""}" data-year="${y}">${y}</button>`
    ).join("");
    row.innerHTML = `<span class="vp-year-label">${t('year')}</span>` +
      `<button class="vpy-btn${!curYear ? " active" : ""}" data-year="">${t('all')}</button>` + btns;
  }
}

async function loadStaticData() {
  try {
    const [meta, index] = await Promise.all([
      fetch("data/meta.json", { cache: "no-cache" }).then(response => response.ok ? response.json() : null),
      loadPaperIndex(),
    ]);
    const years = index?.feed ? Object.keys(index.feed).map(Number) : meta?.years;
    if (years?.length) {
      availableYears = years.filter(year => year <= _currentYear).sort((a, b) => a - b);
      renderYearControls(availableYears);
    }
    const footer = $("#footer-last-updated");
    if (footer && meta?.last_updated) footer.textContent = meta.last_updated;
  } catch (error) {
    console.warn("Could not load paper metadata", error);
  }
}

// ========== 精选模式：本地过滤 ==========
function applyCuratedFilters(papers, semantic = selectedSemanticMembership()) {
  const s = state;
  const q = s.search.toLowerCase();
  let out = papers.filter(p => {
    if (s.venue && p.venue !== s.venue) return false;
    if (s.year && String(p.year) !== String(s.year)) return false;
    if (s.paperType.length && !s.paperType.includes(p.type)) return false;
    if (s.hasCode && !p.has_code) return false;
    if (s.favorites && !favorites.has(p.id)) return false;
    if (researchDirections.hasSelection() && !(semantic ? semantic.matches(p) : researchDirections.keywordFor(p))) return false;
    if (q) {
      const hay = (p.title + " " + (p.authors||[]).join(" ")).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  out.sort((a, b) => {
    if (s.sortBy === "citation_count") return (b.citation_count || 0) - (a.citation_count || 0);
    return String(b.published || "").localeCompare(String(a.published || ""));
  });
  return out;
}

// ========== 速览模式：本地过滤 + 排序 ==========
function applyFeedFilters(papers, semantic = selectedSemanticMembership()) {
  const s = state;
  const q = s.search.toLowerCase();
  let out = papers.filter(p => {
    const n = p._n;
    if (s.year && String(p.year) !== String(s.year)) return false;
    if (s.month && String(n.month) !== String(s.month)) return false;
    if (s.paperType.length && !s.paperType.includes(n.type)) return false;
    if (s.hasCode && !n.hasCode) return false;
    if (s.favorites && !favorites.has(p.id)) return false;
    if (researchDirections.hasSelection() && !(semantic ? semantic.matches(p) : researchDirections.keywordFor(p))) return false;
    if (q) {
      const hay = (p.title + " " + n.authors.join(" ") + " " + n.abs).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  out.sort((a, b) => {
    if (s.sortBy === "citation_count") return (b.citation_count || 0) - (a.citation_count || 0);
    return String(b.published || "").localeCompare(String(a.published || ""));
  });
  return out;
}

// ========== 研究方向统计与论文加载 ==========
let paperViewGeneration = 0;
let activePaperCollection;
let visibleSemanticView;
let renderedMembership;
const openedHistory = new Set();
let directionSnapshot = { directions: [], selectedId: null };
let directionSignature = "";
let topicCountWork;
let topicCounts = {};
let topicYears = {};
let defaultArxivTotal = null;
let dailyCards = {};
let dailyCardWork;
let dashboardScope = { metrics: null, status: "loading" };

const pendingPreviews = new WeakMap();

function visibleMembership(id) {
  const saved = researchMemberships.get(id);
  return saved?.status === "pending" ? pendingPreviews.get(saved) ?? saved : saved;
}

function selectedSemanticMembership() {
  return visibleMembership(directionSnapshot.selectedId);
}

function publishDashboard() {
  const selected = directionSnapshot.directions.find(row => row.id === directionSnapshot.selectedId);
  const scopedName = selected?.name || (currentLang === "zh" ? "全部 arXiv" : "All arXiv");
  const scopeLabel = dashboardScope.filtered
    ? scopedName + (currentLang === "zh" ? " · 当前筛选" : " · Current filters")
    : undefined;
  const day = beijingDateKey();
  const today = dailyCards.day === day ? dailyCards : {};
  const counts = { ...topicCounts };
  const yearsByTopic = { ...topicYears };
  const todayCounts = { ...today.counts };
  const membershipStatuses = {};
  for (const { id, semantic_enabled: semantic } of directionSnapshot.directions) {
    if (!semantic) continue;
    const membership = visibleMembership(id);
    membershipStatuses[id] = membership?.status === "partial" && membership.data?.priority_complete
      ? "backfilling" : membership?.status;
    if (membership?.data?.preliminary_ids?.length) {
      membershipStatuses[id] = membership.localPreview ? "preview" : "preliminary";
    }
    counts[id] = membership?.data?.total;
    const data = membership?.data;
    if (data) yearsByTopic[id] = data.years;
    if (today.total === 0) todayCounts[id] = 0;
    else if (data?.today_date === day && (today.total == null || today.total === data.today_total)) {
      todayCounts[id] = data.today_count;
    }
  }
  $("#match-refresh").hidden = !Object.keys(membershipStatuses).length;
  $("#match-refresh-button").textContent = currentLang === "zh" ? "刷新匹配" : "Refresh matches";
  personalDashboard.update({
    ...dashboardScope, scopeLabel, allTotal: defaultArxivTotal, counts, membershipStatuses,
    allToday: today.total ?? null, todayCounts, coverage: selectedSemanticMembership()?.data, yearsByTopic,
  });
}

function setDashboardScope(metrics, status, filtered = false) {
  dashboardScope = { metrics, status, filtered };
  publishDashboard();
}

function setDashboardDirections(snapshot) {
  const signature = JSON.stringify(snapshot.directions.map(row => [row.id, row.keywords, row.semantic_enabled]));
  if (signature !== directionSignature) {
    directionSignature = signature;
    topicCountWork = null;
    topicCounts = {};
    topicYears = {};
    dailyCardWork = null;
    dailyCards = { ...dailyCards, counts: {} };
  }
  const previous = directionSnapshot.directions.find(row => row.id === directionSnapshot.selectedId);
  const next = snapshot.directions.find(row => row.id === snapshot.selectedId);
  if (snapshot.selectedId !== directionSnapshot.selectedId || previous?.updated_at !== next?.updated_at) {
    dashboardScope = { metrics: null, status: "loading" };
  }
  if (snapshot.ownerId !== directionSnapshot.ownerId || snapshot.selectedId !== directionSnapshot.selectedId ||
      previous?.updated_at !== next?.updated_at) $("#match-refresh-status").textContent = "";
  directionSnapshot = snapshot;
  researchMemberships.setDirections(snapshot);
  personalTrends.setDirections(snapshot);
  personalDashboard.setDirections(snapshot);
  publishDashboard();
  updateTopicCounts();
  if (state.mode === "feed" || state.mode === "trending") void updateDailyCards();
}

async function dailyFeedPapers(index, day, expected) {
  const sameDay = rows => rows.filter(paper => paperPublicationDay(paper) === day);
  const coverage = index?.feed_daily;
  if (coverage?.file && coverage.start <= day && day <= coverage.end) {
    try {
      const rows = sameDay(await fetchPaperShard("data/" + coverage.file));
      if (expected === null || rows.length === expected) return rows;
    } catch (error) {
      console.warn("Could not load daily paper counts", error);
    }
  }
  const archive = getFeedCollection().getState();
  if (archive.status === "ready") {
    const rows = sameDay(archive.rows);
    if (expected === null || rows.length === expected) return rows;
  }
  if (expected !== null) {
    const preview = await loadPaperPreview("feed");
    const rows = sameDay(preview || []);
    if (rows.length === expected) return rows;
  }
  return null;
}

async function updateDailyCards() {
  const day = beijingDateKey();
  if (dailyCardWork?.day === day && dailyCardWork.signature === directionSignature) return;
  const work = { day, signature: directionSignature };
  const directions = directionSnapshot.directions.filter(row => !row.semantic_enabled);
  dailyCardWork = work;

  try {
    const index = await loadPaperIndex();
    if (dailyCardWork !== work) return;
    const dates = index?.feed_stats?.recent_by_date;
    const indexed = dates && typeof dates === "object" && !Array.isArray(dates) ? dates[day] ?? 0 : null;
    const total = Number.isInteger(indexed) && indexed >= 0 ? indexed : null;
    if (total === 0 || (total !== null && !directions.length)) {
      dailyCards = { day, total, counts: Object.fromEntries(directions.map(({ id }) => [id, 0])) };
      publishDashboard();
      return;
    }
    if (total !== null) {
      dailyCards = { day, total, counts: {} };
      publishDashboard();
    }
    const rows = await dailyFeedPapers(index, day, total);
    if (dailyCardWork !== work) return;
    if (!rows) {
      dailyCardWork = null;
      return;
    }
    const counts = Object.fromEntries(directions.map(({ id, keywords }) => {
      const matches = createDirectionMatcher(keywords);
      return [id, rows.filter(matches).length];
    }));
    dailyCards = { day, total: total ?? rows.length, counts };
    publishDashboard();
  } catch (error) {
    if (dailyCardWork === work) dailyCardWork = null;
    console.warn("Could not update daily paper counts", error);
  }
}

function updateTopicCounts() {
  const { rows, status } = getFeedCollection().getState();
  const directions = directionSnapshot.directions.filter(row => !row.semantic_enabled);
  if (status !== "ready" || !directions.length) return;
  if (topicCountWork?.rows === rows && topicCountWork.signature === directionSignature) return;
  const work = { rows, signature: directionSignature };
  topicCountWork = work;
  const prepared = directions.map(({ id, keywords }) => ({ id, matches: createDirectionMatcher(keywords), papers: [] }));
  let offset = 0;

  function scan() {
    if (topicCountWork !== work) return;
    const end = Math.min(offset + 800, rows.length);
    for (; offset < end; offset++) {
      const paper = rows[offset];
      for (const topic of prepared) if (topic.matches(paper)) topic.papers.push(paper);
    }
    if (offset < rows.length) {
      setTimeout(scan, 0);
    } else {
      const scopes = prepared.map(({ id, papers }) => [id, summarizePaperScope(papers)]);
      topicCounts = Object.fromEntries(scopes.map(([id, { total }]) => [id, total]));
      topicYears = Object.fromEntries(scopes.map(([id, { years }]) => [id, years]));
      publishDashboard();
    }
  }
  setTimeout(scan, 0);
}

function publishedArxivScope(index, now = Date.now()) {
  const stats = index?.feed_stats;
  if (!Number.isInteger(stats?.total) || !Array.isArray(stats.years)) return null;
  let recent7 = 0;
  let recent30 = 0;
  for (const [day, count] of Object.entries(stats.recent_by_date || {})) {
    const age = now - Date.parse(day);
    if (age >= 0 && age <= 30 * 864e5) recent30 += count;
    if (age >= 0 && age <= 7 * 864e5) recent7 += count;
  }
  return { total: stats.total, recent7, recent30, years: stats.years };
}

function getActivePaperCollection() {
  if (state.mode === "feed" || state.mode === "trending") return getFeedCollection(state.year);
  if (state.mode === "curated") return getCuratedCollection(state.year);
  return null;
}

function hasPaperFilters() {
  return Boolean(state.year || state.month || state.search || state.venue ||
    state.paperType.length || state.hasCode || state.favorites);
}

function showPaperPreviewBanner(show) {
  $("#paper-preview").hidden = !show;
  $("#paper-preview-label").textContent = currentLang === "zh" ? "当前显示近期论文" : "Showing recent papers";
  $("#paper-load-history").textContent = currentLang === "zh" ? "加载历史论文" : "Load historical papers";
}

$("#paper-load-history").addEventListener("click", () => {
  openedHistory.add(state.mode);
  void reload();
});

async function reload({ preservePage = false } = {}) {
  if (!preservePage) {
    paperPage = 0;
    renderedMembership = undefined;
    visibleSemanticView = undefined;
  }
  const generation = ++paperViewGeneration;
  const isCurrent = () => generation === paperViewGeneration;
  const isDeadlines = state.mode === "deadlines";
  const showDashboard = state.mode === "feed" || state.mode === "trending";
  const showList = state.mode === "feed" || state.mode === "curated";
  const collection = getActivePaperCollection();
  activePaperCollection = collection;
  showPaperPreviewBanner(false);
  $("#dashboard").hidden = !showDashboard;
  $("#personal-topic-navigation").hidden = !showDashboard;
  $("#paper-list").hidden = !showList;
  $("#deadlines-view").hidden = !isDeadlines;
  personalTrends.setVisible(state.mode === "trending");
  researchDirections.showInView(!!collection);
  if (!preservePage) {
    researchDirections.reportResults(collection ? { count: null, status: "loading" } : null);
    $("#paper-pagination").replaceChildren();
  }
  removeLoadingMoreBanner();

  try {
    if (isDeadlines) {
      document.body.classList.add("mode-deadlines");
      await loadAndRenderDeadlines();
      return;
    }
    document.body.classList.remove("mode-deadlines");
    stopDdlTicker();
    stopDdlRefresh();

    const selected = researchDirections.hasSelection();
    const semantic = selectedSemanticMembership();
    const backfilling = semantic?.status === "partial" && !!semantic.data?.priority_complete;
    const classificationStatus = semantic?.status === "error" ? "classificationError"
      : semantic?.status === "ready" ? "ready" : backfilling ? "backfilling" : "classifying";
    const filtered = hasPaperFilters();
    const filter = showDashboard ? applyFeedFilters : applyCuratedFilters;
    const direction = directionSnapshot.directions.find(row => row.id === directionSnapshot.selectedId);
    const semanticView = showList && semantic?.data
      ? JSON.stringify([directionSnapshot.ownerId, direction?.id, direction?.updated_at, state]) : undefined;
    const sameView = preservePage && semanticView && semanticView === visibleSemanticView;
    let confirmed = sameView ? filter(_paperListFull, semantic) : [];

    function renderSemanticPapers(papers, status) {
      const unchanged = renderedMembership === semantic && visibleSemanticView === semanticView
        && (papers.length || paperLoadStatus === status) && papers.length === _paperListFull.length
        && papers.every((paper, index) => paper === _paperListFull[index]);
      paperLoadStatus = status;
      if (!unchanged) render(papers);
      renderedMembership = semantic;
      visibleSemanticView = semanticView;
    }

    if (showDashboard && !preservePage) setDashboardScope(null, "loading", filtered);
    if (showList && !preservePage) {
      _paperListFull = [];
      const label = currentLang === "zh" ? "正在加载论文…" : "Loading papers…";
      $("#paper-list").innerHTML = `<div class="loading">${label}</div>`;
    }
    if (sameView) renderSemanticPapers(confirmed, semantic.status === "partial" ? "classifying" : "loading");
    if (!collection) return;

    const index = showDashboard ? await loadPaperIndex() : null;
    if (!isCurrent()) return;
    if (showDashboard) void updateDailyCards();
    const archiveStats = publishedArxivScope(index);
    if (archiveStats) defaultArxivTotal = archiveStats.total;
    const saved = researchMemberships.get(directionSnapshot.selectedId);
    if (saved?.status === "pending" && direction && state.mode === "feed") {
      const matches = createDirectionMatcher([direction.name, ...direction.keywords]);
      const current = () => isCurrent() && saved === researchMemberships.get(direction.id);
      const history = getFeedCollection();
      activePaperCollection = history;
      const showPreview = (rows, status, label) => {
        if (!current()) return;
        const hits = rows.filter(matches);
        const data = { ...summarizePaperScope(hits), preliminary_ids: hits.map(row => row.id) };
        const local = { status: "partial", matches, data, isPreliminary: matches, localPreview: true };
        pendingPreviews.set(saved, local);
        const visible = filter(hits, local);
        paperLoadStatus = status === "partial" ? "partial" : "classifying";
        render(visible);
        setDashboardScope(filtered ? summarizePaperScope(visible) : data, paperLoadStatus, filtered);
        researchDirections.reportResults({ count: visible.length, status: "partial", semantic: status !== "partial" });
        if (status === "loading") showLoadingMoreBanner(label);
        else removeLoadingMoreBanner();
      };
      const cached = history.getState();
      if (cached.status === "ready") {
        showPreview(cached.rows, "ready");
        return;
      }
      let previewRows = cached.rows;
      if (!previewRows.length) {
        const recent = await loadPaperPreview("feed:recent");
        if (!current()) return;
        if (recent?.length) showPreview(recent, "loading");
        const extended = await loadPaperPreview("feed:extended");
        if (!current()) return;
        previewRows = _dedupeById([...(recent || []), ...(extended || [])]);
        if (extended?.length) showPreview(previewRows, "loading");
      }
      let lastRows;
      let lastStatus;
      const updateHistory = ({ rows, status, label }) => {
        if (!current() || (rows === lastRows && status === lastStatus)) return;
        lastRows = rows;
        lastStatus = status;
        const candidates = status === "ready" ? rows : _dedupeById([...rows, ...previewRows]);
        showPreview(candidates, status, label);
      };
      await history.load(updateHistory);
      updateHistory(history.getState());
      return;
    }
    if (semantic) {
      if (showDashboard) {
        const metrics = !filtered ? semantic.data : sameView ? summarizePaperScope(confirmed) : null;
        setDashboardScope(metrics, classificationStatus, filtered);
      }
      if (!semantic.data || semantic.data.total === 0 || (!showList && !filtered)) {
        researchDirections.reportResults({
          count: semantic.data?.total ?? null,
          status: semantic.status,
          semantic: true,
          curated: state.mode === "curated",
          backfilling,
        });
        if (showList) {
          if (!semantic.data) {
            _paperListFull = [];
            visibleSemanticView = undefined;
            $("#paper-list").replaceChildren();
            $("#paper-pagination").replaceChildren();
          } else {
            renderSemanticPapers([], semantic.status === "partial" ? "classifying" : classificationStatus);
          }
        }
        return;
      }
    }
    const allScope = showDashboard && !selected && !filtered;
    if (allScope && archiveStats) {
      setDashboardScope(archiveStats, "ready");
      if (!showList) {
        researchDirections.reportResults(null);
        return;
      }
    }

    const previewKey = showDashboard ? "feed" : "curated:all";
    const needsHistory = selected || filtered || !showList || openedHistory.has(state.mode) ||
      state.sortBy !== "published_at";
    const preview = needsHistory ? paperPreviewCache.get(previewKey) : await loadPaperPreview(previewKey);
    if (!isCurrent()) return;
    if (semantic?.data && state.mode === "feed") {
      const recent = await loadPaperPreview("feed:recent");
      if (!isCurrent()) return;
      confirmed = _dedupeById([...(recent || preview || []).filter(semantic.matches), ...confirmed]);
      const complete = confirmed.length === semantic.data.total;
      if (confirmed.length || complete) {
        const matching = filter(confirmed, semantic);
        const listStatus = semantic.status === "partial" ? "classifying" : complete ? "ready" : "loading";
        renderSemanticPapers(matching, listStatus);
        if (filtered) setDashboardScope(summarizePaperScope(matching), classificationStatus, true);
        researchDirections.reportResults({
          count: matching.length, status: complete || semantic.status === "partial" ? semantic.status : "loading",
          semantic: complete || semantic.status === "partial", backfilling,
        });
        if (complete) return;
      }
    }
    if (preview?.length && !needsHistory) {
      const papers = filter(preview);
      paperLoadStatus = "ready";
      render(papers);
      if (showDashboard && !archiveStats) setDashboardScope(summarizePaperScope(papers), "preview");
      researchDirections.reportResults(null);
      showPaperPreviewBanner(true);
      return;
    }

    const matchedYears = !state.year && state.mode === "feed" ? semantic?.data.years : null;
    const viewCollection = matchedYears?.length === 1
      ? getFeedCollection(String(matchedYears[0].year)) : collection;
    activePaperCollection = viewCollection;
    let lastRows;
    let lastStatus;
    const update = ({ rows, status, label }) => {
      if (!isCurrent()) return;
      if (rows !== lastRows || status !== lastStatus) {
        lastRows = rows;
        lastStatus = status;
        const candidates = semantic && confirmed.length
          ? _dedupeById([...rows, ...confirmed]) : rows.length || status !== "loading" ? rows : preview || [];
        const papers = filter(candidates, semantic);
        const listStatus = status !== "partial" && semantic?.status === "partial" ? "classifying" : status;
        if (showList) {
          if (semantic) renderSemanticPapers(papers, listStatus);
          else {
            paperLoadStatus = listStatus;
            render(papers);
          }
        }
        if (showDashboard) {
          if (!state.year && viewCollection === collection && status === "ready") {
            if (defaultArxivTotal === null) defaultArxivTotal = rows.length;
            updateTopicCounts();
            void updateDailyCards();
          }
          if (semantic) {
            if (filtered) setDashboardScope(summarizePaperScope(papers), status === "partial" ? status : classificationStatus, true);
          } else if (!allScope || !archiveStats) {
            const metrics = summarizePaperScope(papers);
            if (status === "ready" && !filtered && directionSnapshot.selectedId) {
              topicCounts = { ...topicCounts, [directionSnapshot.selectedId]: metrics.total };
            }
            setDashboardScope(metrics, status, filtered);
          } else {
            publishDashboard();
          }
        }
        const showClassification = semantic && status !== "partial" &&
          (status === "ready" || semantic.status === "partial");
        researchDirections.reportResults({
          count: papers.length,
          status: showClassification ? semantic.status : status,
          semantic: !!showClassification,
          curated: state.mode === "curated",
          backfilling,
        });
      }
      if (showList && status === "loading" && !selected) showLoadingMoreBanner(label);
      else removeLoadingMoreBanner();
    };
    await viewCollection.load(update);
    update(viewCollection.getState());
  } catch (error) {
    if (!isCurrent()) return;
    if (showDashboard) setDashboardScope(null, "partial", hasPaperFilters());
    if (showList) {
      const label = currentLang === "zh" ? "加载失败" : "Could not load papers";
      $("#paper-list").innerHTML = `<div class="loading">${label}: ${esc(error.message)}</div>`;
    }
    researchDirections.reportResults(collection ? { count: null, status: "partial" } : null);
  }
}

// ========== CCF Deadlines ==========

let deadlinesCache = null;
let ddlActiveRank = "";
let ddlCheckedSubs = new Set(); // empty = all checked
let ddlHideExpired = true;
let ddlSearch = "";
let ddlPage = 0;
const DDL_PAGE_SIZE = 10;
let ddlTickTimer = null;
let ddlRefreshTimer = null;
let ddlSubsBuiltLang = "";
const DDL_REFRESH_INTERVAL = 30 * 60 * 1000; // 30 minutes

const DDL_SUB_NAMES = {
  AI: "Artificial Intelligence", CG: "Graphics & Multimedia",
  CT: "Computing Theory", DB: "Database / Data Mining",
  DS: "Computer Architecture", HI: "Human-Computer Interaction",
  MX: "Interdisciplinary", NW: "Network Systems",
  SC: "Security", SE: "Software Engineering",
};
const DDL_SUB_NAMES_ZH = {
  AI: "人工智能", CG: "计算机图形学与多媒体",
  CT: "计算机科学理论", DB: "数据库/数据挖掘/内容检索",
  DS: "计算机体系结构/并行与分布计算/存储系统", HI: "人机交互与普适计算",
  MX: "交叉/综合/新兴", NW: "计算机网络",
  SC: "网络与信息安全", SE: "软件工程/系统软件/程序设计语言",
};
function ddlSubName(s) {
  return (currentLang === "zh" ? DDL_SUB_NAMES_ZH[s] : DDL_SUB_NAMES[s]) || s;
}

async function loadAndRenderDeadlines() {
  if (!deadlinesCache) {
    try {
      const data = await fetch("data/deadlines.json?v=" + Date.now()).then(r => r.ok ? r.json() : null);
      deadlinesCache = data;
    } catch (e) {
      $("#deadlines-list").innerHTML = `<div class="loading">Failed to load</div>`;
      return;
    }
  }
  if (!deadlinesCache) {
    $("#deadlines-list").innerHTML = `<div class="loading">${t("noDeadlines")}</div>`;
    return;
  }
  buildSubCheckboxes();
  renderDeadlines();
  startDdlTicker();
  startDdlRefresh();
}

function startDdlTicker() {
  if (ddlTickTimer) return;
  ddlTickTimer = setInterval(tickCountdowns, 1000);
}

function stopDdlTicker() {
  if (ddlTickTimer) { clearInterval(ddlTickTimer); ddlTickTimer = null; }
}

function startDdlRefresh() {
  if (ddlRefreshTimer) return;
  ddlRefreshTimer = setInterval(async () => {
    deadlinesCache = null;
    ddlSubsBuiltLang = "";
    await loadAndRenderDeadlines();
  }, DDL_REFRESH_INTERVAL);
}

function stopDdlRefresh() {
  if (ddlRefreshTimer) { clearInterval(ddlRefreshTimer); ddlRefreshTimer = null; }
}

function tickCountdowns() {
  const now = new Date();
  document.querySelectorAll(".ddl-cd-live").forEach(el => {
    const dl = new Date(el.dataset.deadline);
    const ms = dl - now;
    if (ms <= 0) { el.textContent = "Expired"; return; }
    if (ms < 86400000) {
      // < 24h: show hh:mm:ss
      const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
      const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
      const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
      el.textContent = `${h}h ${m}m ${s}s`;
    } else {
      const days = Math.floor(ms / 86400000);
      const hours = Math.floor((ms % 86400000) / 3600000);
      el.textContent = `${days}d ${hours}h`;
    }
  });
}

function buildSubCheckboxes() {
  if (ddlSubsBuiltLang === currentLang) return;
  ddlSubsBuiltLang = currentLang;
  const container = $("#ddl-sub-filter");
  container.innerHTML = "";
  const subs = [...new Set((deadlinesCache.conferences || []).map(c => c.sub))].filter(Boolean).sort();
  if (ddlCheckedSubs.size === 0) subs.forEach(s => ddlCheckedSubs.add(s));

  // Select-all row
  const allLabel = document.createElement("label");
  allLabel.className = "ddl-check-label ddl-check-all";
  const allCb = document.createElement("input");
  allCb.type = "checkbox"; allCb.id = "ddl-cb-all";
  allCb.checked = ddlCheckedSubs.size === subs.length;
  allCb.addEventListener("change", () => {
    if (allCb.checked) {
      subs.forEach(s => ddlCheckedSubs.add(s));
    } else {
      ddlCheckedSubs.clear();
    }
    container.querySelectorAll(".ddl-sub-cb").forEach(cb => { cb.checked = allCb.checked; });
    ddlPage = 0; renderDeadlines();
  });
  allLabel.appendChild(allCb);
  allLabel.appendChild(document.createTextNode(" " + (currentLang === "zh" ? "全选" : "Select All")));
  container.appendChild(allLabel);

  // Grid of sub checkboxes
  const grid = document.createElement("div");
  grid.className = "ddl-sub-grid";
  subs.forEach(s => {
    const label = document.createElement("label");
    label.className = "ddl-check-label";
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.className = "ddl-sub-cb"; cb.dataset.sub = s;
    cb.checked = ddlCheckedSubs.has(s);
    cb.addEventListener("change", () => {
      if (cb.checked) ddlCheckedSubs.add(s); else ddlCheckedSubs.delete(s);
      const allCheck = document.getElementById("ddl-cb-all");
      if (allCheck) allCheck.checked = ddlCheckedSubs.size === subs.length;
      ddlPage = 0; renderDeadlines();
    });
    label.appendChild(cb);
    label.appendChild(document.createTextNode(" " + ddlSubName(s)));
    grid.appendChild(label);
  });
  container.appendChild(grid);
}

function ddlProgressBar(absDl, dl, now) {
  const start = absDl ? absDl.getTime() : dl.getTime() - 90 * 86400000;
  const end = dl.getTime();
  const span = end - start;
  if (span <= 0) return "";

  const nowMs = now.getTime();
  const pos = Math.min(100, Math.max(0, (nowMs - start) / span * 100));
  const absPos = absDl ? Math.min(100, Math.max(0, (absDl.getTime() - start) / span * 100)) : null;

  const fmtShort = d => { const m = d.getMonth()+1; const day = d.getDate(); return `${m<10?"0"+m:m}/${day<10?"0"+day:day}`; };
  const fmtFull = d => {
    const pad = n => String(n).padStart(2,"0");
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  const tipAlign = pct => pct < 20 ? " tip-left" : pct > 80 ? " tip-right" : "";

  const absDot = absPos !== null
    ? `<div class="ddl-pb-dot ddl-pb-abstract${tipAlign(absPos)}" style="left:${absPos}%" data-tip="Abstract: ${fmtFull(absDl)}"></div>`
    : "";
  const nowDot = `<div class="ddl-pb-dot ddl-pb-now${tipAlign(pos)}" style="left:${pos}%" data-tip="${fmtFull(now)}"></div>`;
  const endDot = `<div class="ddl-pb-dot ddl-pb-end" style="left:100%" data-tip="Deadline: ${fmtFull(dl)}"><span class="ddl-pb-end-label">${fmtShort(dl)}</span></div>`;

  return `<div class="ddl-progress">
    <div class="ddl-pb-track">
      <div class="ddl-pb-past" style="width:${pos}%"></div>
      <div class="ddl-pb-future" style="left:${pos}%;width:${100-pos}%"></div>
      ${absDot}${nowDot}${endDot}
    </div>
  </div>`;
}

function renderDeadlines() {
  const now = new Date();
  const q = ddlSearch.toLowerCase();
  const all = (deadlinesCache?.conferences || []).filter(c => {
    if (ddlActiveRank === "N") { if (["A","B","C"].includes(c.ccf)) return false; }
    else if (ddlActiveRank && c.ccf !== ddlActiveRank) return false;
    if (ddlCheckedSubs.size > 0 && !ddlCheckedSubs.has(c.sub)) return false;
    if (ddlHideExpired && new Date(c.deadline) < now) return false;
    if (q && !c.title.toLowerCase().includes(q) && !c.full_name.toLowerCase().includes(q)) return false;
    return true;
  });
  // upcoming (soonest first) then expired (most recent first)
  const upcoming = all.filter(c => new Date(c.deadline) >= now);
  const expired  = all.filter(c => new Date(c.deadline) < now).reverse();
  const confs = [...upcoming, ...expired];

  const list = $("#deadlines-list");
  const pagination = $("#ddl-pagination");

  if (!confs.length) {
    list.innerHTML = `<div class="loading">${t("noDeadlines")}</div>`;
    pagination.innerHTML = "";
    return;
  }

  const totalPages = Math.ceil(confs.length / DDL_PAGE_SIZE);
  ddlPage = Math.min(ddlPage, totalPages - 1);
  const page = confs.slice(ddlPage * DDL_PAGE_SIZE, (ddlPage + 1) * DDL_PAGE_SIZE);

  list.innerHTML = page.map(c => {
    const dl = new Date(c.deadline);
    const diffMs = dl - now;
    const diffDays = Math.floor(diffMs / 86400000);
    const absDl = c.abstract_deadline ? new Date(c.abstract_deadline) : null;
    const expired = diffMs < 0;

    let cdCls = expired ? "ddl-expired" : diffDays <= 7 ? "ddl-urgent" : diffDays <= 30 ? "ddl-soon" : "ddl-ok";
    const urgencyCls = expired ? "" : diffDays <= 7 ? " is-urgent" : diffDays <= 30 ? " is-soon" : " is-ok";

    let cdText;
    if (expired) {
      cdText = `${Math.abs(diffDays)}d ago`;
    } else if (diffMs < 86400000) {
      const h = String(Math.floor(diffMs / 3600000)).padStart(2, "0");
      const m = String(Math.floor((diffMs % 3600000) / 60000)).padStart(2, "0");
      const s = String(Math.floor((diffMs % 60000) / 1000)).padStart(2, "0");
      cdText = `${h}h ${m}m ${s}s`;
    } else {
      cdText = `${diffDays}d ${Math.floor((diffMs % 86400000) / 3600000)}h`;
    }

    const rankCls = `ccf-rank-${(c.ccf||"").toLowerCase()}`;
    const ccfBadge = c.ccf && ["A","B","C"].includes(c.ccf)
      ? `<span class="ddl-rank ${rankCls}">CCF ${esc(c.ccf)}</span>`
      : `<span class="ddl-rank ccf-rank-none">Non-CCF</span>`;
    const fmtDt = d => {
      const yyyy = d.getFullYear(), mm = String(d.getMonth()+1).padStart(2,"0"), dd = String(d.getDate()).padStart(2,"0");
      const hh = String(d.getHours()).padStart(2,"0"), mi = String(d.getMinutes()).padStart(2,"0");
      return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
    };
    const liveAttr = !expired ? ` data-deadline="${c.deadline}"` : "";

    return `<div class="ddl-card${expired ? " ddl-card-expired" : urgencyCls}">
      <div class="ddl-card-main">
        <div class="ddl-card-info">
          <div class="ddl-name">${esc(c.title)} <span class="ddl-year">${c.year}</span></div>
          ${c.date || c.place ? `<div class="ddl-meta">${[c.date, c.place].filter(Boolean).map(esc).join(" · ")}</div>` : ""}
          <div class="ddl-fullname">${esc(c.full_name)}</div>
          <div class="ddl-badges">
            ${ccfBadge}
            <span class="ddl-sub-tag">${esc(c.sub)}</span>
            ${c.comment ? `<span class="ddl-note"><span class="ddl-note-prefix">NOTE:</span> ${esc(c.comment)}</span>` : ""}
          </div>
          <div class="ddl-sub-plain">${esc(ddlSubName(c.sub))}</div>
        </div>
        <div class="ddl-card-timing">
          <div class="ddl-countdown ${cdCls}"><span class="ddl-cd-live"${liveAttr}>${cdText}</span></div>
          ${absDl ? `<div class="ddl-timing-row"><span class="ddl-label">Abstract</span> ${fmtDt(absDl)} <span class="ddl-tz">${esc(c.timezone)}</span></div>` : ""}
          <div class="ddl-timing-row"><span class="ddl-label">Deadline</span> ${fmtDt(dl)} <span class="ddl-tz">${esc(c.timezone)}</span></div>
          ${c.link ? `<div class="ddl-timing-row"><span class="ddl-label">Website</span> <a href="${esc(c.link)}" target="_blank" rel="noopener" class="ddl-site-link">${esc(c.link.replace(/^https?:\/\//,""))}</a></div>` : ""}
        </div>
      </div>
      ${ddlProgressBar(absDl, dl, now)}
    </div>`;
  }).join("");

  // Pagination bar with page number buttons
  const goTo = p => { ddlPage = p; renderDeadlines(); $("#deadlines-view").scrollIntoView({behavior:"smooth", block:"start"}); };
  const MAX_BTNS = 7;
  let pages = [];
  if (totalPages <= MAX_BTNS) {
    pages = Array.from({length: totalPages}, (_, i) => i);
  } else {
    // always show first, last, current ±1, with ellipsis
    const set = new Set([0, totalPages-1, ddlPage, ddlPage-1, ddlPage+1].filter(p => p >= 0 && p < totalPages));
    pages = [...set].sort((a,b) => a-b);
  }
  let pgHtml = `<button class="ddl-pg-btn" ${ddlPage===0?"disabled":""} data-p="${ddlPage-1}">&#8592;</button>`;
  let prev = -1;
  for (const p of pages) {
    if (prev !== -1 && p > prev + 1) pgHtml += `<span class="ddl-pg-ellipsis">…</span>`;
    pgHtml += `<button class="ddl-pg-btn${p===ddlPage?" active":""}" data-p="${p}">${p+1}</button>`;
    prev = p;
  }
  pgHtml += `<button class="ddl-pg-btn" ${ddlPage>=totalPages-1?"disabled":""} data-p="${ddlPage+1}">&#8594;</button>`;
  pgHtml += currentLang === "en"
    ? `<span class="ddl-pg-total">${confs.length} total</span>`
    : `<span class="ddl-pg-total">共 ${confs.length} 条</span>`;
  pagination.innerHTML = pgHtml;
  pagination.querySelectorAll(".ddl-pg-btn[data-p]").forEach(btn => {
    if (!btn.disabled) btn.addEventListener("click", () => goTo(+btn.dataset.p));
  });

  // Mobile: tap dot to toggle tooltip; tap elsewhere to dismiss
  pagination.closest("#deadlines-view").querySelectorAll(".ddl-pb-dot[data-tip]").forEach(dot => {
    dot.addEventListener("click", e => {
      e.stopPropagation();
      const active = dot.classList.contains("tip-active");
      document.querySelectorAll(".ddl-pb-dot.tip-active").forEach(d => d.classList.remove("tip-active"));
      if (!active) dot.classList.add("tip-active");
    });
  });
  if (!window._ddlDotDismiss) {
    window._ddlDotDismiss = true;
    document.addEventListener("click", () => {
      document.querySelectorAll(".ddl-pb-dot.tip-active").forEach(d => d.classList.remove("tip-active"));
    });
  }

  tickCountdowns();
}

// Deadlines filter events
document.querySelectorAll(".ddl-rank-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".ddl-rank-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    ddlActiveRank = btn.dataset.rank;
    ddlPage = 0;
    if (deadlinesCache) renderDeadlines();
  });
});

$("#ddl-hide-expired")?.addEventListener("change", e => {
  ddlHideExpired = e.target.checked;
  ddlPage = 0;
  if (deadlinesCache) renderDeadlines();
});

$("#ddl-search")?.addEventListener("input", e => {
  ddlSearch = e.target.value.trim();
  ddlPage = 0;
  if (deadlinesCache) renderDeadlines();
});

// ========== 事件绑定 ==========
document.querySelectorAll(".mode-tab").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".mode-tab").forEach(x => x.classList.remove("active"));
    b.classList.add("active");
    state.mode = b.dataset.mode;
    setCuratedMode(state.mode === "curated");
    reload();
  })
);

$(".search").addEventListener("input", (e) => {
  clearTimeout(window.__searchTimer);
  window.__searchTimer = setTimeout(() => {
    state.search = e.target.value.trim();
    reload();
  }, 300);
});

$("#filter-year").addEventListener("change", (e) => {
  state.year = e.target.value;
  document.querySelectorAll(".vpy-btn").forEach(b =>
    b.classList.toggle("active", b.dataset.year === state.year));
  reload();
});
$("#sort-by").addEventListener("change", (e) => { state.sortBy = e.target.value; reload(); });

// 期刊/会议筛选
$("#filter-venue").addEventListener("change", (e) => {
  state.venue = e.target.value;
  reload();
});

document.querySelectorAll("input[name='source']").forEach((i) =>
  i.addEventListener("change", () => {
    state.source = [...document.querySelectorAll("input[name='source']:checked")].map(x => x.value);
    reload();
  })
);
$("#filter-has-code").addEventListener("change", (e) => {
  state.hasCode = e.target.checked;
  reload();
});
$("#filter-month").addEventListener("change", (e) => { state.month = e.target.value; reload(); });
$("#filter-favorites").addEventListener("change", (e) => { state.favorites = e.target.checked; reload(); });

document.querySelectorAll("input[name='type']").forEach((i) =>
  i.addEventListener("change", () => {
    state.paperType = [...document.querySelectorAll("input[name='type']:checked")].map(x => x.value);
    reload();
  })
);

// 年份快选
document.querySelector("#vp-year-row")?.addEventListener("click", e => {
  const btn = e.target.closest(".vpy-btn");
  if (!btn) return;
  state.year = btn.dataset.year;
  document.querySelectorAll(".vpy-btn").forEach(b =>
    b.classList.toggle("active", b.dataset.year === state.year));
  // 同步 sidebar year select
  $("#filter-year").value = state.year;
  reload();
});
$("#venue-picker-body").addEventListener("click", e => {
  // 折叠/展开
  const toggle = e.target.closest(".vpc-category-toggle");
  if (toggle) {
    const target = document.getElementById(toggle.dataset.target);
    const open = toggle.classList.toggle("open");
    target?.classList.toggle("collapsed", !open);
    toggle.querySelector(".vpc-toggle-icon").textContent = open ? "▲" : "▼";
    return;
  }
  // 选 venue
  const chip = e.target.closest(".vpc-chip");
  if (!chip) return;
  const v = chip.dataset.venue;
  state.venue = state.venue === v ? "" : v;
  $("#filter-venue").value = state.venue;
  document.querySelectorAll(".vpc-chip").forEach(c =>
    c.classList.toggle("active", c.dataset.venue === state.venue));
  reload();
});

function closeDetail() {
  const panel = $("#detail-panel");
  panel.classList.remove("active");
  $(".layout").classList.remove("has-detail");
  const btn = $("#detail-close");
  if (btn) btn.style.display = "";
  setTimeout(() => { panel.hidden = true; }, 300);
}
$("#detail-close").addEventListener("click", closeDetail);
$("#detail-close-desktop")?.addEventListener("click", closeDetail);

// 手机端：右滑手势关闭详情面板
(function () {
  const panel = $("#detail-panel");
  let touchStartX = 0, touchStartY = 0;
  panel.addEventListener("touchstart", (e) => {
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }, { passive: true });
  panel.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    // 右滑距离 > 60px 且水平位移大于垂直位移（避免误触滚动）
    if (dx > 60 && Math.abs(dx) > Math.abs(dy)) closeDetail();
  }, { passive: true });
})();

// ========== 收藏汇总 Modal ==========
function openFavModal() {
  const modal = $("#fav-modal");
  modal.hidden = false;
  modal.style.display = "flex";
  updateFavCount();
  renderTagSidebar();
  renderFavModalBody();
}

function closeFavModal() {
  const m = $("#fav-modal");
  m.hidden = true; m.style.display = "none";
  closeTagPicker();
}

$("#btn-favorites-summary").addEventListener("click", openFavModal);
$("#fav-modal-close").addEventListener("click", closeFavModal);
$("#fav-modal").querySelector(".fav-modal-backdrop").addEventListener("click", closeFavModal);
$("#fav-clear").addEventListener("click", () => {
  if (!favorites.size) return;
  if (!confirm(t('clearFavConfirm').replace('{n}', favorites.size))) return;
  favorites.clear(); saveFavorites();
  renderTagSidebar(); renderFavModalBody(); reload();
});
// ── 导出工具函数 ──────────────────────────────────────────────────────────
function getFavItems() {
  const allCached = [...allFeedCached(), ...allCuratedCached()];
  const seen = new Set();
  return [...favorites]
    .map(id => allCached.find(p => p.id === id))
    .filter(p => p && !seen.has(p.id) && seen.add(p.id));
}

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportCSV(items) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const cols = t('csvCols').split(',');
  const csvEsc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = items.map(p => {
    const authors = (p.authors || []).join("; ");
    const tags = getTagsForPaper(p.id).map(t => t.name).join("; ");
    return [
      p.title, authors, p.year ?? "", p.venue ?? "",
      tags, p.citation_count ?? "",
      p.arxiv_url ?? "", p.pdf_url ?? "", p.code ?? ""
    ].map(csvEsc).join(",");
  });
  const bom = "﻿"; // UTF-8 BOM，让 Excel 正确识别中文
  downloadBlob(bom + [cols.map(csvEsc).join(","), ...rows].join("\r\n"),
    `paperscope-favorites-${dateStr}.csv`, "text/csv;charset=utf-8");
}

function exportBibTeX(items) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const sanitizeKey = s => String(s || "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 20);
  const bibEsc = s => String(s || "").replace(/[{}&%$#_^~\\]/g, c => `\\${c}`);
  const entries = items.map(p => {
    const authors = (p.authors || []).join(" and ");
    // key = 第一作者姓+年份+id前4位
    const firstAuthor = (p.authors?.[0] || "unknown").split(/\s+/).pop();
    const key = sanitizeKey(firstAuthor) + (p.year ?? "") + sanitizeKey((p.id || "").slice(0, 5));
    const venue = p.venue || "arXiv";
    const type = (p.venue && !p.arxiv_url?.includes("arxiv")) ? "article" : "misc";
    const urlField = p.arxiv_url ? `  url          = {${p.arxiv_url}},\n` : (p.pdf_url ? `  url          = {${p.pdf_url}},\n` : "");
    const codeField = p.code ? `  note         = {Code: ${p.code}},\n` : "";
    const tagsField = getTagsForPaper(p.id).map(t => t.name);
    const keywordsField = tagsField.length ? `  keywords     = {${tagsField.join(", ")}},\n` : "";
    return `@${type}{${key},\n  title        = {${bibEsc(p.title)}},\n  author       = {${bibEsc(authors)}},\n  year         = {${p.year ?? ""}},\n  journal      = {${bibEsc(venue)}},\n${urlField}${codeField}${keywordsField}}`;
  });
  downloadBlob(entries.join("\n\n"),
    `paperscope-favorites-${dateStr}.bib`, "text/plain;charset=utf-8");
}

function exportJSON(items) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const withTags = items.map(p => ({ ...p, _tags: getTagsForPaper(p.id).map(t => t.name) }));
  downloadBlob(JSON.stringify(withTags, null, 2),
    `paperscope-favorites-${dateStr}.json`, "application/json");
}

// ── 导出按钮 & 菜单 ──────────────────────────────────────────────────────
const favExportMenu = $("#fav-export-menu");
let _exportMenuCloseHandler = null;

function closeExportMenu() {
  favExportMenu.hidden = true;
  if (_exportMenuCloseHandler) {
    document.removeEventListener("click", _exportMenuCloseHandler);
    _exportMenuCloseHandler = null;
  }
}

$("#fav-export").addEventListener("click", (e) => {
  e.stopPropagation();
  const isOpen = !favExportMenu.hidden;
  closeExportMenu();
  if (!isOpen) {
    favExportMenu.hidden = false;
    setTimeout(() => {
      _exportMenuCloseHandler = () => closeExportMenu();
      document.addEventListener("click", _exportMenuCloseHandler, { once: true });
    }, 10);
  }
});

favExportMenu.addEventListener("click", (e) => {
  e.stopPropagation();
  const item = e.target.closest(".fav-export-item");
  if (!item) return;
  const fmt = item.dataset.fmt;
  closeExportMenu();
  const items = getFavItems();
  if (!items.length) { alert(t('noExportItems')); return; }
  if (fmt === "csv")  exportCSV(items);
  if (fmt === "bib")  exportBibTeX(items);
  if (fmt === "json") exportJSON(items);
});

// ==================== Auth ====================

const authModal   = $("#auth-modal");
const authBtnEl   = $("#btn-auth");
const researchMemberships = createResearchMemberships({
  onChange: changed => {
    personalTrends.setDirections(directionSnapshot);
    publishDashboard();
    if (changed.has(directionSnapshot.selectedId) && getActivePaperCollection()) {
      void reload({ preservePage: true });
    }
  },
});
const personalTrends = createResearchTrends({
  root: $("#personal-ai-trends"),
  content: $("#personal-ai-trend-reports"),
  language: () => currentLang,
  membershipFor: id => researchMemberships.get(id),
});
let nextIndexCheck = 0;
let checkingIndex = false;

async function refreshPublishedFeed(force) {
  if (checkingIndex || (!force && Date.now() < nextIndexCheck)) return;
  if (!["feed", "trending"].includes(state.mode)) return;
  checkingIndex = true;
  try {
    const previous = await loadPaperIndex();
    const response = await fetch("data/paper_index.json", {
      cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return;
    const index = await response.json();
    if (index?.version !== 1 || !index.feed_stats || !index.revisions || !index.feed) return;
    nextIndexCheck = Date.now() + 5 * 60_000;
    const versions = data => Object.values(data?.feed || {}).sort().map(file => [file, data.revisions?.[file]]);
    if (JSON.stringify(versions(previous)) === JSON.stringify(versions(index)) &&
        previous?.feed_daily?.start === index.feed_daily?.start) return;
    paperIndexRequest = Promise.resolve(index);
    fetchPaperShard = newShardFetcher();
    feedCollections.clear();
    paperPreviewCache.clear();
    topicCountWork = dailyCardWork = null;
    dailyCards = {};
    topicCounts = {};
    topicYears = {};
    availableYears = Object.keys(index.feed).map(Number).sort((a, b) => a - b);
    renderYearControls(availableYears);
    if (["feed", "trending"].includes(state.mode)) await reload({ preservePage: true });
  } catch {
    console.warn("Could not refresh the published paper index. Will retry.");
  } finally {
    checkingIndex = false;
  }
}

async function refreshVisibleMemberships(manual = false) {
  if (document.hidden || state.mode === "deadlines") return;
  void refreshPublishedFeed(manual);
  const button = $("#match-refresh-button");
  const status = $("#match-refresh-status");
  const snapshot = directionSnapshot;
  const zh = currentLang === "zh";
  if (manual) {
    button.disabled = true;
    status.textContent = zh ? "正在读取最新结果…" : "Checking for new results…";
  }
  try {
    const result = await researchMemberships.revalidate({ full: manual });
    if (snapshot !== directionSnapshot || !result) return;
    if (result.failed) {
      status.textContent = zh ? "部分结果读取失败，请重试。" : "Some results could not be refreshed. Try again.";
      return;
    }
    const ids = snapshot.selectedId ? [snapshot.selectedId] : snapshot.directions.map(row => row.id);
    const matches = ids.map(id => researchMemberships.get(id)).filter(Boolean);
    const changed = ids.some(id => result.changed.has(id));
    const checked = new Date().toLocaleTimeString(zh ? "zh-CN" : "en-US");
    const message = !matches.some(entry => entry.data)
      ? (zh ? "等待后台首次写入" : "Waiting for the first saved results")
      : changed ? (zh ? "匹配结果已更新" : "Matches updated")
        : (zh ? "后台暂无新结果" : "No newer results");
    status.textContent = checked + " · " + message;
    if (manual && !changed && snapshot.selectedId && matches.length) void reload({ preservePage: true });
  } finally {
    if (manual) button.disabled = false;
    personalTrends.revalidate();
  }
}
$("#match-refresh-button").addEventListener("click", () => refreshVisibleMemberships(true));
document.addEventListener("visibilitychange", () => refreshVisibleMemberships());
setInterval(refreshVisibleMemberships, 30_000);
const personalDashboard = createPersonalDashboard({
  navigation: $("#personal-topic-navigation"),
  cards: $("#personal-topic-cards"),
  metrics: $("#personal-metric-cards"),
  chart: $("#personal-publication-chart"),
  chartLegend: $("#personal-publication-legend"),
  chartNote: $("#personal-publication-note"),
  scopeTitle: $("#personal-scope-title"),
  scopeStatus: $("#personal-scope-status"),
  language: () => currentLang,
  onSelect: id => researchDirections.selectDirection(id),
});
const researchDirections = createResearchDirections({
  root: $("#research-directions"),
  results: $("#direction-results"),
  language: () => currentLang,
  onChange: setDashboardDirections,
  onSignIn: () => authBtnEl.click(),
  onSelect: () => void reload(),
  onRetry: () => {
    if (selectedSemanticMembership()?.status === "error") researchMemberships.revalidate({ force: true });
    else void activePaperCollection?.retry();
  },
});

/** 打开 / 关闭 Auth Modal */
function openAuthModal()  { authModal.hidden = false; document.body.style.overflow = "hidden"; }
function closeAuthModal() { authModal.hidden = true;  document.body.style.overflow = ""; }

function setAuthAvatar(container, user) {
  const rawUrl = user.user_metadata?.avatar_url;
  if (typeof rawUrl === "string" && rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (url.protocol === "https:") {
        const image = document.createElement("img");
        image.src = url.href;
        image.alt = "";
        image.referrerPolicy = "no-referrer";
        container.replaceChildren(image);
        return;
      }
    } catch {
      // Fall back to the default avatar when profile metadata is malformed.
    }
  }
  container.textContent = "👤";
}

// 更新顶栏按钮外观
function updateAuthButton(user) {
  if (user) {
    const email = String(user.email || user.user_metadata?.email || "已登录");
    const name = document.createElement("span");
    name.textContent = email.split("@")[0].slice(0, 12);
    const avatar = document.createElement("span");
    avatar.className = "btn-avatar";
    setAuthAvatar(avatar, user);
    authBtnEl.classList.add("logged-in");
    authBtnEl.replaceChildren(avatar, name);
  } else {
    authBtnEl.classList.remove("logged-in");
    authBtnEl.textContent = t("login");
  }
}

// 确保登录状态在页面加载后正确显示
function ensureAuthDisplay() {
  const sess = getStoredSession();
  if (sess?.user) {
    updateAuthButton(sess.user);
  }
}

// 监听 auth 状态变化
onAuthStateChange(user => {
  researchDirections.setOwner(user);
  updateAuthButton(user?.id ? user : null);
  if (!authModal.hidden) {
    if (user?.id) showLoggedInView(user);
    else showLoginView();
  }
});

// 处理 OAuth 回调（页面 URL hash 里携带 access_token）
handleOAuthCallback();

// 页面加载完成后再次确认登录状态显示
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", ensureAuthDisplay);
} else {
  ensureAuthDisplay();
}

// 定期检查登录状态（防止 localStorage 被意外清除）
setInterval(ensureAuthDisplay, 5000);

// 点击登录按钮
authBtnEl.addEventListener("click", () => {
  const sess = getStoredSession();
  if (sess?.user) {
    // 已登录 → 打开 modal 显示账户信息
    showLoggedInView(sess.user);
    openAuthModal();
  } else {
    showLoginView();
    openAuthModal();
  }
});

// 关闭按钮 & backdrop 点击
$("#auth-close").addEventListener("click", closeAuthModal);
$("#auth-backdrop").addEventListener("click", closeAuthModal);

// ESC 键关闭
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !authModal.hidden) closeAuthModal();
});

// ==================== About Modal ====================
const aboutModal = $("#about-modal");

function openAboutModal() {
  aboutModal.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeAboutModal() {
  aboutModal.hidden = true;
  document.body.style.overflow = "";
}

$("#btn-about").addEventListener("click", openAboutModal);
$("#about-close").addEventListener("click", closeAboutModal);
$("#about-backdrop").addEventListener("click", closeAboutModal);

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !aboutModal.hidden) closeAboutModal();
});

// Tab 切换：登录 / 注册
document.querySelectorAll(".auth-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".auth-tab").forEach(t => t.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.tab;
    document.querySelectorAll(".auth-form").forEach(f => f.classList.toggle("hidden", f.dataset.tab !== target));
    $("#auth-form-login").classList.toggle("hidden", target !== "login");
    $("#auth-form-register").classList.toggle("hidden", target !== "register");
    clearAuthErrors();
  });
});

function clearAuthErrors() {
  $("#auth-err-login").textContent = "";
  $("#auth-err-register").textContent = "";
}

function showLoginView() {
  $("#auth-logged-in").classList.add("hidden");
  $("#auth-form-login").classList.remove("hidden");
  $("#auth-form-register").classList.add("hidden");
  $("#auth-github").style.display = "";
  document.querySelector(".auth-divider").style.display = "";
  document.querySelectorAll(".auth-tab").forEach(t => t.classList.toggle("active", t.dataset.tab === "login"));
  document.querySelector(".auth-tabs").style.display = "";
}

function showLoggedInView(user) {
  $("#auth-form-login").classList.add("hidden");
  $("#auth-form-register").classList.add("hidden");
  document.querySelectorAll(".auth-tab").forEach(t => t.classList.remove("active"));
  document.querySelector(".auth-tabs").style.display = "none";
  document.querySelector(".auth-divider").style.display = "none";
  $("#auth-github").style.display = "none";

  const email = user.email || user.user_metadata?.email || "已登录";
  setAuthAvatar($("#auth-avatar"), user);
  $("#auth-user-email").textContent = email;
  $("#auth-logged-in").classList.remove("hidden");
}

// 登录表单提交
$("#auth-form-login").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("#auth-email-login").value.trim();
  const pass  = $("#auth-pass-login").value;
  const errEl = $("#auth-err-login");
  const btn   = e.target.querySelector(".auth-submit");
  errEl.textContent = "";
  btn.disabled = true;
  btn.textContent = "登录中...";
  try {
    const data = await signInWithEmail(email, pass);
    closeAuthModal();
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "登录";
  }
});

// 注册表单提交
$("#auth-form-register").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("#auth-email-register").value.trim();
  const pass  = $("#auth-pass-register").value;
  const errEl = $("#auth-err-register");
  const btn   = e.target.querySelector(".auth-submit");
  errEl.textContent = "";
  if (pass.length < 8) { errEl.textContent = "密码至少 8 位"; return; }
  btn.disabled = true;
  btn.textContent = "注册中...";
  try {
    const data = await signUpWithEmail(email, pass);
    if (data.access_token) {
      closeAuthModal();
    } else {
      // Supabase 默认需要邮件确认
      errEl.style.color = "var(--physical-ai)";
      errEl.textContent = "注册成功！请查收确认邮件后登录。";
    }
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "注册";
  }
});

// GitHub OAuth
$("#auth-github").addEventListener("click", () => signInWithGitHub());

// 退出登录
$("#auth-signout").addEventListener("click", async () => {
  await signOut();
  showLoginView();
});

// ========== 主题切换（白天 / 黑夜 二态，首次访问跟随系统） ==========
const themeBtn = $("#theme-toggle");

function applyTheme(theme, animate = false) {
  // theme: "dark" | "light"
  if (animate) {
    document.documentElement.classList.add("theme-switching");
    setTimeout(() => document.documentElement.classList.remove("theme-switching"), 400);
  }
  if (theme === "light") {
    document.documentElement.setAttribute("data-theme", "light");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  themeBtn.title = theme === "light" ? "Switch to dark mode" : "Switch to light mode";
  localStorage.setItem("theme", theme);
}

themeBtn.addEventListener("click", () => {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  applyTheme(isLight ? "dark" : "light", true);
});

// 跟随系统主题变化（仅当用户尚未做过明确选择时）
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  const saved = localStorage.getItem("theme");
  if (saved !== "dark" && saved !== "light") applyTheme(e.matches ? "dark" : "light", true);
});

const langToggleBtn = $("#lang-toggle");

function updateLangButton() {
  langToggleBtn.textContent = currentLang === "en" ? "🌐 EN" : "🌐 中文";
}

function toggleLanguage() {
  const newLang = currentLang === "en" ? "zh" : "en";
  setLanguage(newLang);
  updateLangButton();
  document.documentElement.lang = newLang;
  researchDirections.redraw();
  if (getActivePaperCollection() && researchDirections.hasSelection()) renderPaperPage();
  showPaperPreviewBanner(!$("#paper-preview").hidden);
  renderYearControls(availableYears);
  if (state.mode === "curated") {
    void renderVenuePicker();
  }
  if (state.mode === "deadlines" && deadlinesCache) {
    ddlSubsBuiltLang = ""; // force rebuild with new language
    buildSubCheckboxes();
    renderDeadlines();
  }
}



langToggleBtn?.addEventListener("click", toggleLanguage);

// ========== Sidebar Toggle ==========
const sidebarToggle = document.getElementById("sidebar-toggle");
const sidebarContent = document.getElementById("sidebar-content");

sidebarToggle?.addEventListener("click", () => {
  sidebarContent?.classList.toggle("open");
});

// 初始化主题：saved choice 优先；未保存则跟随系统偏好
{
  const saved = localStorage.getItem("theme");
  if (saved === "light" || saved === "dark") {
    applyTheme(saved);
  } else {
    applyTheme(window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  }
}

// ========== 初始化 ==========
updateFavCount();
// 初始化语言（默认英文）
updateLangButton();
updateUI();
void reload();
void loadStaticData();
