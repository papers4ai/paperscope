import {
  listResearchDirections, createResearchDirection, updateResearchDirection, deleteResearchDirection,
} from "./research-directions-api.js?v=20261212g";
import { createResearchLogo, normalizeResearchLogo, RESEARCH_LOGOS } from "./research-logos.js?v=20261212g";

function normalizeKeyword(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function parseDirection(name, keywordText, { semanticEnabled = false } = {}) {
  const trimmed = name.trim();
  if ([...trimmed].length < 1 || [...trimmed].length > 50) throw new Error("invalidName");
  const keywordError = semanticEnabled ? "invalidSemanticKeywords" : "invalidKeywords";
  const unique = new Map();
  for (const keyword of keywordText.split(/[,，、\n]/).map(word => word.trim()).filter(Boolean)) {
    if ([...keyword].length > 80) throw new Error(keywordError);
    const key = normalizeKeyword(keyword);
    if (!unique.has(key)) unique.set(key, keyword);
  }
  if ((!semanticEnabled && unique.size < 1) || unique.size > 20) throw new Error(keywordError);
  return { name: trimmed, keywords: [...unique.values()] };
}

export function createDirectionMatcher(keywords) {
  const terms = keywords.map(word => ({ word, key: normalizeKeyword(word) })).filter(term => term.key);
  const matches = new WeakMap();
  return paper => {
    if (!matches.has(paper)) {
      const title = normalizeKeyword(paper.title);
      const abstract = normalizeKeyword(paper.abstract || paper.abstract_short || paper.abstract_excerpt);
      const hit = terms.find(({ key }) => title.includes(key) || abstract.includes(key));
      matches.set(paper, hit?.word ?? null);
    }
    return matches.get(paper);
  };
}

const COPY = {
  en: {
    heading: "My research directions", login: "Sign in to manage", all: "All directions",
    add: "Add", edit: "Edit", delete: "Delete", retry: "Retry",
    save: "Save", cancel: "Cancel", name: "Name", keywords: "Keywords",
    hint: "Separate keywords with commas or new lines. Any one can match.",
    semanticHint: "Optional hints for the model. Separate keywords with commas or new lines.",
    semantic: "AI semantic matching", literal: "Keyword matching",
    logo: "Card icon",
    semanticDisclosure: "When enabled, Paperscope sends this direction's name and keyword hints along with public paper titles and abstract excerpts to the configured AI model provider.",
    loading: "Loading directions…", empty: "Add a direction to find relevant papers.",
    failed: "Could not load directions.", saveFailed: "Could not save. Try again.",
    deleteFailed: "Could not delete. Try again.", duplicate: "A direction with that name already exists.",
    reconcileFailed: "Could not refresh directions. Try again to check the latest version.",
    conflict: "This direction changed since you started editing. Your draft is still in the form.",
    latest: "The latest saved name is “{name}” and its keywords are {keywords}. Matching mode is {mode}.",
    replaceWithDraft: "Replace with my draft", deleted: "This direction has already been deleted.",
    invalidName: "Use a name of 1–50 characters.",
    invalidKeywords: "Enter 1–20 keywords, up to 80 characters each.",
    invalidSemanticKeywords: "Enter up to 20 keywords, with up to 80 characters each.",
    expired: "Your session expired. Sign in again.",
    confirm: "Delete “{name}”?", match: "Matched keyword",
    matches: "{name} · {count} matches in this view",
    scanning: "Loading older papers…", partial: "Some paper files could not be loaded.",
    semanticScanning: "Loading AI matches…",
    semanticPending: "Waiting for AI matching.",
    semanticPartial: "AI matching is still in progress. Showing confirmed matches.",
    semanticBackfilling: "Recent papers are ready. Older papers are being classified.",
    semanticError: "Could not load AI matches.",
    semanticCurated: "Semantic results in Publications cover papers with matched arXiv IDs.",
  },
  zh: {
    heading: "我的研究方向", login: "登录后管理", all: "全部方向",
    add: "新增", edit: "编辑", delete: "删除", retry: "重试",
    save: "保存", cancel: "取消", name: "方向名称", keywords: "关键词",
    hint: "用逗号或换行分隔。标题或摘要命中任意一个词即可。",
    semanticHint: "可选，用于提示模型。多个关键词用逗号或换行分隔。",
    semantic: "AI 语义匹配", literal: "关键词匹配",
    logo: "卡片图标",
    semanticDisclosure: "开启后，Paperscope 会将此方向的名称、关键词提示，以及公开论文的标题和摘要片段发送给配置的 AI 模型服务商。",
    loading: "正在加载研究方向…", empty: "新增方向，查找相关论文。",
    failed: "研究方向加载失败。", saveFailed: "保存失败，请重试。",
    deleteFailed: "删除失败，请重试。", duplicate: "已有同名研究方向。",
    reconcileFailed: "无法刷新研究方向，请重试以查看最新版本。",
    conflict: "编辑期间，此方向已被修改。表单中仍保留你的草稿。",
    latest: "最新保存的名称为「{name}」，关键词为 {keywords}，匹配方式为{mode}。",
    replaceWithDraft: "用我的草稿替换", deleted: "此研究方向已被删除。",
    invalidName: "方向名称须为 1–50 个字符。",
    invalidKeywords: "请输入 1–20 个关键词，每个最多 80 个字符。",
    invalidSemanticKeywords: "最多可填写 20 个关键词，每个最多 80 个字符。",
    expired: "登录已过期，请重新登录。",
    confirm: "删除「{name}」？", match: "命中关键词",
    matches: "{name} · 当前视图匹配 {count} 篇",
    scanning: "正在加载历史论文…", partial: "部分论文文件加载失败。",
    semanticScanning: "正在加载 AI 匹配结果…",
    semanticPending: "正在等待 AI 匹配。",
    semanticPartial: "AI 匹配仍在进行，当前显示已确认的论文。",
    semanticBackfilling: "近期论文已匹配，正在补齐历史论文。",
    semanticError: "无法加载 AI 匹配结果。",
    semanticCurated: "出版物的语义匹配仅覆盖具有匹配 arXiv 编号的论文。",
  },
};

export function createResearchDirections({ root, results, language, onSignIn, onSelect, onRetry, onChange }) {
  const get = id => root.querySelector("#direction-" + id);
  const select = get("select");
  const form = get("form");
  const nameInput = get("name");
  const keywordInput = get("keywords");
  const semanticInput = get("semantic");
  const logoPicker = get("logo-picker");
  const resultText = results.querySelector("#direction-result-text");
  const retry = results.querySelector("#direction-retry");
  const strings = () => COPY[language()] || COPY.en;
  let owner = null;
  let controller = new AbortController();
  let rows = [];
  let selection = null;
  let matcher = null;
  let editing = null;
  let reconcileId = null;
  let busy = false;
  let listState = "idle";
  let notice = "";
  let paperStatus = null;

  const logoButtons = RESEARCH_LOGOS.map(option => {
    const document = logoPicker.ownerDocument;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "research-logo-option";
    button.append(createResearchLogo(document, option.id));
    button.addEventListener("click", () => {
      if (!editing || busy) return;
      editing.logo = option.id;
      renderLogoOptions();
    });
    return { option, button };
  });
  logoPicker.replaceChildren(...logoButtons.map(({ button }) => button));

  function renderLogoOptions() {
    const locale = language() === "zh" ? "zh" : "en";
    for (const { option, button } of logoButtons) {
      button.title = option[locale];
      button.setAttribute("aria-label", option[locale]);
      button.setAttribute("aria-pressed", String(option.id === editing?.logo));
    }
  }

  function canSelectDirection() {
    return !!owner && !busy && listState === "ready" && editing === null && rows.length > 0;
  }

  function getSnapshot() {
    return {
      directions: rows.map(({ id, name, keywords, updated_at, semantic_enabled, logo }) => ({
        id, name, keywords: [...keywords], updated_at, semantic_enabled: semantic_enabled === true,
        logo: normalizeResearchLogo(logo),
      })),
      selectedId: selection?.id ?? null,
      canSelect: canSelectDirection(),
      signedIn: !!owner,
      loading: listState === "loading",
      ownerId: owner,
      listStatus: listState,
    };
  }

  function choose(row) {
    selection = row;
    matcher = row && !row.semantic_enabled ? createDirectionMatcher(row.keywords) : null;
    redraw();
    onSelect();
  }

  function selectDirection(id) {
    if (!canSelectDirection()) return false;
    const row = id === null || id === "" ? null : rows.find(direction => direction.id === id);
    if (row === undefined) return false;
    if (row !== selection) {
      form.reset();
      notice = "";
      choose(row);
    }
    return true;
  }

  function redrawResults() {
    const copy = strings();
    const state = paperStatus;
    results.hidden = !state || (!selection && state.status !== "partial" && state.status !== "error");
    if (results.hidden) {
      resultText.textContent = "";
      retry.hidden = true;
      return;
    }
    const count = state.count;
    const parts = [];
    if (selection && count !== null) {
      parts.push(copy.matches.replace(/\{(name|count)\}/g, (_, key) =>
        key === "name" ? selection.name : String(count)));
    }
    if (state.status === "loading") parts.push(state.semantic ? copy.semanticScanning : copy.scanning);
    if (state.status === "pending") parts.push(copy.semanticPending);
    if (state.status === "partial") {
      parts.push(state.semantic ? (state.backfilling ? copy.semanticBackfilling : copy.semanticPartial) : copy.partial);
    }
    if (state.status === "error") parts.push(copy.semanticError);
    if (state.semantic && state.curated) parts.push(copy.semanticCurated);
    resultText.textContent = parts.join(" · ");
    retry.hidden = !(state.status === "error" || (state.status === "partial" && !state.semantic));
    retry.textContent = copy.retry;
  }

  function redrawHint() {
    const copy = strings();
    keywordInput.required = !semanticInput.checked;
    get("keyword-hint").textContent = semanticInput.checked ? copy.semanticHint : copy.hint;
  }

  function redraw() {
    const copy = strings();
    for (const node of root.querySelectorAll("[data-direction-text]")) {
      node.textContent = copy[node.dataset.directionText];
    }
    redrawHint();
    get("login").hidden = !!owner;
    get("controls").hidden = !owner;
    select.replaceChildren(new Option(copy.all, ""),
      ...rows.map(row => new Option(row.name, row.id)));
    select.value = selection?.id || "";
    const ready = !busy && listState === "ready";
    select.disabled = !canSelectDirection();
    get("add").disabled = !ready || editing !== null;
    get("edit").disabled = !ready || !selection || editing !== null;
    get("delete").disabled = !ready || !selection || editing !== null;
    get("list-retry").hidden = listState !== "failed";
    get("list-retry").disabled = busy;
    const defaultNotices = {
      loading: copy.loading,
      failed: reconcileId ? copy.reconcileFailed : copy.failed,
      ready: rows.length ? "" : copy.empty,
    };
    const review = editing?.review;
    const messages = [copy[notice] || defaultNotices[listState]];
    if (review) {
      const saved = {
        name: review.name, keywords: review.keywords.join(", "),
        mode: review.semantic_enabled ? copy.semantic : copy.literal,
      };
      messages.push(copy.latest.replace(/\{(name|keywords|mode)\}/g, (_, key) => saved[key]));
    }
    get("notice").textContent = messages.filter(Boolean).join(" ");
    form.hidden = editing === null;
    for (const input of form.elements) input.disabled = busy;
    if (editing) renderLogoOptions();
    get("save").textContent = review ? copy.replaceWithDraft : copy.save;
    get("save").disabled = !ready;
    redrawResults();
    onChange?.(getSnapshot());
  }

  async function loadList() {
    if (!owner || listState === "loading") return;
    const { signal } = controller;
    listState = "loading";
    notice = "";
    redraw();
    try {
      const list = await listResearchDirections(owner, { signal });
      if (signal.aborted) return;
      rows = list;
      listState = "ready";
      if (reconcileId) {
        const latest = rows.find(row => row.id === reconcileId);
        if (latest && editing?.id === reconcileId) {
          editing = { ...editing, updatedAt: latest.updated_at, review: latest };
          notice = "conflict";
        } else if (!latest) {
          if (editing?.id === reconcileId) {
            editing = null;
            form.reset();
          }
          notice = "deleted";
        }
        reconcileId = null;
      }
      if (selection) {
        choose(rows.find(row => row.id === selection.id) || null);
        return;
      }
    } catch (error) {
      if (signal.aborted) return;
      listState = "failed";
      notice = error.code === "AUTH_REQUIRED" ? "expired" : "";
    }
    redraw();
  }

  function setOwner(user) {
    const next = user?.id || null;
    if (owner === next) return;
    controller.abort();
    controller = new AbortController();
    owner = next;
    const hadSelection = !!selection;
    rows = [];
    selection = null;
    matcher = null;
    editing = null;
    reconcileId = null;
    busy = false;
    listState = "idle";
    notice = "";
    form.reset();
    redraw();
    if (hadSelection) onSelect();
    if (owner) void loadList();
  }

  function openForm(row) {
    const logo = normalizeResearchLogo(row?.logo);
    editing = { id: row?.id, updatedAt: row?.updated_at, logo, initialLogo: logo };
    nameInput.value = row?.name || "";
    keywordInput.value = row?.keywords.join("\n") || "";
    semanticInput.checked = row ? row.semantic_enabled === true : true;
    notice = "";
    redraw();
    nameInput.focus();
  }

  async function mutate(id, action, failure) {
    const { signal } = controller;
    busy = true;
    notice = "";
    redraw();
    try {
      const apply = await action({ signal });
      if (!signal.aborted) apply();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === "DIRECTION_CONFLICT" || error.code === "DIRECTION_NOT_FOUND") {
        reconcileId = id;
        await loadList();
      } else {
        notice = error.code === "23505" ? "duplicate" : error.code === "AUTH_REQUIRED" ? "expired" : failure;
      }
    } finally {
      if (!signal.aborted) {
        busy = false;
        redraw();
      }
    }
  }

  get("login").addEventListener("click", onSignIn);
  get("list-retry").addEventListener("click", loadList);
  retry.addEventListener("click", onRetry);
  select.addEventListener("change", () => {
    if (!selectDirection(select.value)) select.value = selection?.id || "";
  });
  semanticInput.addEventListener("change", redrawHint);
  get("add").addEventListener("click", () => openForm(null));
  get("edit").addEventListener("click", () => openForm(selection));
  get("cancel").addEventListener("click", () => {
    editing = null;
    form.reset();
    notice = "";
    redraw();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!owner || busy || listState !== "ready" || !editing) return;
    let values;
    try {
      const semanticEnabled = semanticInput.checked === true;
      values = {
        ...parseDirection(nameInput.value, keywordInput.value, { semanticEnabled }),
        semantic_enabled: semanticEnabled,
      };
      if (!editing.id || editing.logo !== editing.initialLogo) values.logo = editing.logo;
    } catch (error) {
      notice = error.message;
      redraw();
      return;
    }
    const { id, updatedAt } = editing;
    void mutate(id, async options => {
      const row = id
        ? await updateResearchDirection(owner, id, values, { ...options, expectedUpdatedAt: updatedAt })
        : await createResearchDirection(owner, values, options);
      return () => {
        rows = [...rows.filter(item => item.id !== row.id), row];
        rows.sort((a, b) => a.name.localeCompare(b.name, language()));
        editing = null;
        form.reset();
        if (selection?.id === row.id && selection.updated_at === row.updated_at) {
          selection = row;
          redraw();
        } else {
          choose(row);
        }
      };
    }, "saveFailed");
  });
  get("delete").addEventListener("click", () => {
    const id = selection?.id;
    if (!owner || busy || !id || !window.confirm(strings().confirm.replace("{name}", () => selection.name))) return;
    void mutate(id, async options => {
      await deleteResearchDirection(owner, id, options);
      return () => {
        rows = rows.filter(row => row.id !== id);
        choose(null);
      };
    }, "deleteFailed");
  });

  redraw();
  return {
    setOwner,
    redraw,
    getSnapshot,
    selectDirection,
    showInView(show) { root.hidden = !show; },
    reportResults(state) { paperStatus = state; redrawResults(); },
    hasSelection() { return !!selection; },
    keywordFor(paper) { return matcher?.(paper) ?? null; },
    matchLabel() { return strings().match; },
  };
}
