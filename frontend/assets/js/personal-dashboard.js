const COPY = {
  en: {
    all: "All arXiv",
    total: "Papers",
    topicPapers: "papers",
    recent7: "Last 7 days",
    recent30: "Last 30 days",
    today: "Today",
    todayDescription: "Papers published today (Beijing date)",
    todayUnavailable: "Today's publication count is unavailable",
    directionsLoading: "Loading your directions…",
    loading: "Loading papers…",
    loadingWithMetrics: "Loading more papers. Counts are based on papers loaded so far.",
    partial: "Some paper files could not be loaded. Counts are based on available papers.",
    preview: "Counts are based on the recent preview.",
    classifying: "AI is classifying papers. Counts cover the papers classified so far.",
    classifyingProgress: "AI has classified {classified} of {total} indexed arXiv papers.",
    backfilling: "Backfilling history. The latest seven days are complete.",
    classificationError: "Could not load AI classification results.",
    topicLoading: "Loading AI matches",
    topicPending: "Waiting for AI matching",
    topicPartial: "AI matching in progress",
    topicBackfilling: "Backfilling history",
    topicError: "AI matches unavailable",
    topicHistory: "Historical count pending",
    chartLabel: "Publications by year",
    chartEmpty: "No publication-year data.",
    chartLoading: "Waiting for publication-year data…",
  },
  zh: {
    all: "全部 arXiv",
    total: "论文数",
    topicPapers: "篇论文",
    recent7: "近 7 天",
    recent30: "近 30 天",
    today: "今日",
    todayDescription: "今日发表的论文（北京时间）",
    todayUnavailable: "暂无今日发表量",
    directionsLoading: "正在加载你的研究方向…",
    loading: "正在加载论文…",
    loadingWithMetrics: "正在加载更多论文，统计基于已加载的论文。",
    partial: "部分论文文件加载失败，统计基于可用的论文。",
    preview: "统计基于近期论文预览。",
    classifying: "AI 正在归类，当前统计基于已完成归类的论文。",
    classifyingProgress: "AI 已归类 {classified} 篇，本站共收录 {total} 篇 arXiv 论文。",
    backfilling: "正在补齐历史，最近 7 天已完成归类。",
    classificationError: "无法加载 AI 归类结果。",
    topicLoading: "正在加载 AI 匹配结果",
    topicPending: "等待 AI 匹配",
    topicPartial: "AI 匹配进行中",
    topicBackfilling: "正在补齐历史",
    topicError: "AI 匹配结果暂不可用",
    topicHistory: "等待历史统计",
    chartLabel: "各年发表量",
    chartEmpty: "暂无发表年份数据。",
    chartLoading: "正在加载发表年份数据…",
  },
};

const DAY = 86_400_000;
const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v(\d+))?$/i;
const METRICS = ["total", "recent7", "recent30"];
const TOPIC_STATUS = {
  loading: "topicLoading", pending: "topicPending", partial: "topicPartial",
  backfilling: "topicBackfilling", error: "topicError", history: "topicHistory",
};
const BEIJING_DATE = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});

export function beijingDateKey(now = Date.now()) {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = Object.fromEntries(BEIJING_DATE.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function paperIdentity(id) {
  if (typeof id !== "string" || !id.trim()) return { key: Symbol(), version: 0 };
  const raw = id.trim();
  const bare = raw
    .replace(/^arxiv:\s*/i, "")
    .replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i, "")
    .replace(/\.pdf$/i, "");
  const arxiv = bare.match(ARXIV_ID);
  if (!arxiv) return { key: raw, version: Infinity };
  return { key: `arxiv:${arxiv[1].toLowerCase()}`, version: arxiv[2] ? Number(arxiv[2]) : Infinity };
}

function publicationDate(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const prefix = text.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/)?.[1];
  if (!prefix) return null;
  const day = new Date(prefix);
  const time = Date.parse(text);
  if (!Number.isFinite(time) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== prefix) {
    return null;
  }
  return { time, day: prefix, year: Number(prefix.slice(0, 4)) };
}

export function paperPublicationDay(paper) {
  // The sharded index groups publications by their stored calendar date.
  return (publicationDate(paper?.published) ?? publicationDate(paper?.published_at))?.day;
}

function validYear(value) {
  const year = typeof value === "string" && /^\d{4}$/.test(value.trim()) ? Number(value) : value;
  return Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null;
}

export function summarizePaperScope(papers, now = Date.now()) {
  const unique = new Map();
  for (const paper of papers ?? []) {
    if (!paper || typeof paper !== "object" || Array.isArray(paper)) continue;
    const { key, version } = paperIdentity(paper.id);
    const existing = unique.get(key);
    if (!existing || version > existing.version) unique.set(key, { paper, version });
  }

  const nowTime = new Date(now).getTime();
  const counts = new Map();
  let recent7 = 0;
  let recent30 = 0;
  for (const { paper } of unique.values()) {
    const published = publicationDate(paper.published) ?? publicationDate(paper.published_at);
    const year = validYear(published?.year) ?? validYear(paper.year);
    if (year !== null) counts.set(year, (counts.get(year) ?? 0) + 1);
    if (!published || !(published.time <= nowTime)) continue;
    if (published.time >= nowTime - 30 * DAY) recent30++;
    if (published.time >= nowTime - 7 * DAY) recent7++;
  }
  const years = [...counts].sort(([left], [right]) => left - right)
    .map(([year, count]) => ({ year, count }));
  return { total: unique.size, recent7, recent30, years };
}

const isCount = value => Number.isFinite(value) && value >= 0;

export function createPersonalDashboard({
  navigation, cards, metrics, chart, scopeTitle, scopeStatus, language, onSelect,
}) {
  const document = navigation.ownerDocument;
  const create = (tag, className) => {
    const element = document.createElement(tag);
    element.className = className;
    return element;
  };
  const button = className => {
    const element = create("button", className);
    element.type = "button";
    return element;
  };
  function stat(element) {
    const value = create("span", "stat-value");
    const label = create("span", "stat-label");
    element.append(value, label);
    return { element, value, label };
  }

  function topicCard(index) {
    const element = button("personal-topic-card");
    const label = create("span", "personal-topic-title");
    const numbers = create("span", "personal-topic-numbers");
    const total = create("span", "personal-topic-total");
    const value = create("span", "personal-topic-count");
    const unit = create("span", "personal-topic-unit");
    const daily = create("span", "personal-topic-daily");
    const keywords = create("span", "personal-topic-keywords");
    const status = create("span", "personal-topic-membership");
    total.append(value, unit);
    numbers.append(total, daily);
    element.append(label, numbers, keywords, status);

    const prefix = `${cards.id || "personal-topic-cards"}-${index}`;
    label.id = prefix + "-title";
    total.id = prefix + "-total";
    daily.id = prefix + "-daily";
    keywords.id = prefix + "-keywords";
    status.id = prefix + "-status";
    element.setAttribute("aria-labelledby", label.id);
    element.setAttribute("aria-describedby", [total.id, daily.id, keywords.id, status.id].join(" "));
    return { element, label, value, unit, daily, keywords, status };
  }

  let directions = [];
  let selectedId = null;
  let signedIn = false;
  let canSelect = false;
  let loading = false;
  let allTotal = null;
  let allToday = null;
  let counts = {};
  let todayCounts = {};
  let membershipStatuses = {};
  let scope = { status: "loading", metrics: null };
  let controls = [];

  const directionStatus = create("span", "personal-topic-state");
  directionStatus.setAttribute("role", "status");
  scopeStatus.setAttribute("aria-live", "polite");
  chart.setAttribute("role", "group");
  const metricCards = METRICS.map(key => {
    const entry = stat(create("div", "stat-card personal-metric"));
    entry.element.dataset.key = key;
    return entry;
  });
  metrics.replaceChildren(...metricCards.map(({ element }) => element));

  function rebuildControls() {
    controls = [null, ...directions.map(({ id }) => id)].map((id, index) => {
      const tab = button("domain-tab personal-topic-tab");
      const card = topicCard(index);
      for (const control of [tab, card.element]) {
        control.dataset.directionId = id ?? "";
        control.addEventListener("click", () => {
          if (!control.disabled) onSelect(id);
        });
      }
      if (id === null) card.element.dataset.key = "total";
      return { id, tab, card };
    });
    navigation.replaceChildren(...controls.map(({ tab }) => tab), directionStatus);
    cards.replaceChildren(...controls.map(({ card }) => card.element));
  }

  function renderChart(strings, format) {
    chart.setAttribute("aria-label", strings.chartLabel);
    const years = (scope.metrics?.years ?? []).filter(row => validYear(row?.year) !== null && isCount(row.count))
      .sort((a, b) => a.year - b.year);
    if (!years.length) {
      const empty = create("p", "personal-trend-empty");
      empty.textContent = ["loading", "classifying", "backfilling"].includes(scope.status) ? strings.chartLoading : strings.chartEmpty;
      chart.replaceChildren(empty);
      return;
    }
    const max = Math.max(1, ...years.map(row => row.count));
    const rows = years.map(({ year, count }) => {
      const row = create("div", "personal-trend-row");
      const yearLabel = create("span", "personal-trend-year");
      yearLabel.textContent = String(year);
      const track = create("div", "personal-trend-track");
      track.setAttribute("aria-hidden", "true");
      const fill = create("div", "personal-trend-fill");
      fill.style.width = `${count / max * 100}%`;
      track.append(fill);
      const countLabel = create("span", "personal-trend-count");
      countLabel.textContent = format(count);
      row.append(yearLabel, track, countLabel);
      return row;
    });
    chart.replaceChildren(...rows);
  }

  function render() {
    const locale = typeof language === "function" ? language() : language;
    const strings = COPY[locale] || COPY.en;
    const numberFormat = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US");
    const format = value => isCount(value) ? numberFormat.format(value) : "—";

    directionStatus.hidden = !signedIn || !loading;
    directionStatus.textContent = directionStatus.hidden ? "" : strings.directionsLoading;
    controls.forEach(({ id, tab, card }, index) => {
      const direction = id === null ? null : directions[index - 1];
      const label = direction?.name ?? strings.all;
      const selected = id === selectedId;
      const count = id === null ? allTotal : (Object.hasOwn(counts, id) ? counts[id] : null);
      const today = id === null ? allToday : (Object.hasOwn(todayCounts, id) ? todayCounts[id] : null);
      tab.textContent = label;
      card.label.textContent = label;
      card.value.textContent = format(count);
      card.unit.textContent = " " + strings.topicPapers;
      const knownToday = isCount(today);
      card.daily.textContent = `${strings.today} ${knownToday ? "+" : ""}${format(today)}`;
      card.daily.title = knownToday ? strings.todayDescription : strings.todayUnavailable;
      card.daily.classList.toggle("has-increase", today > 0);
      const membership = id === null ? null : membershipStatuses[id] ?? (direction.semantic ? "loading" : null);
      const status = membership ?? (direction && !isCount(count) ? "history" : "");
      card.status.dataset.status = status;
      card.status.textContent = Object.hasOwn(TOPIC_STATUS, status) ? strings[TOPIC_STATUS[status]] : "";
      card.status.hidden = !card.status.textContent;
      card.keywords.hidden = !direction?.keywords.length;
      if (card.terms !== direction?.terms) {
        card.terms = direction?.terms;
        card.keywords.replaceChildren(...(direction?.keywords ?? []).map(keyword => {
          const tag = create("span", "personal-topic-keyword");
          tag.textContent = keyword;
          return tag;
        }));
      }
      for (const control of [tab, card.element]) {
        control.disabled = id !== null && (!canSelect || loading);
        control.classList.toggle("active", selected);
        control.setAttribute("aria-pressed", String(selected));
      }
    });

    scopeTitle.textContent = scope.scopeLabel || directions.find(({ id }) => id === selectedId)?.name || strings.all;
    let notice = strings[scope.status] ?? "";
    if (scope.status === "loading" && scope.metrics) notice = strings.loadingWithMetrics;
    if (scope.status === "classifying" && isCount(scope.coverage?.classified) && isCount(scope.coverage?.corpus_total)) {
      notice = strings.classifyingProgress.replace("{classified}", format(scope.coverage.classified))
        .replace("{total}", format(scope.coverage.corpus_total));
    }
    scopeStatus.textContent = notice;
    scopeStatus.hidden = !notice;
    metrics.setAttribute("aria-busy", String(scope.status === "loading"));
    METRICS.forEach((key, index) => {
      metricCards[index].label.textContent = strings[key];
      metricCards[index].value.textContent = format(scope.metrics?.[key]);
    });
    renderChart(strings, format);
  }

  rebuildControls();
  render();

  return {
    setDirections({ directions: next = [], selectedId: nextId, canSelect: selectable,
                    signedIn: authenticated, loading: pending }) {
      const visible = authenticated ? next
        .filter(direction => typeof direction?.id === "string" && direction.id && typeof direction.name === "string")
        .map(({ id, name, keywords, semantic_enabled }) => {
          const savedKeywords = Array.isArray(keywords) ? keywords : [];
          return { id, name, keywords: savedKeywords, terms: JSON.stringify(savedKeywords), semantic: semantic_enabled === true };
        }) : [];
      const target = visible.find(({ id }) => id === nextId) ?? null;
      const former = directions.find(({ id }) => id === selectedId);
      if ((target?.id ?? null) !== selectedId || former?.name !== target?.name || former?.terms !== target?.terms
          || former?.semantic !== target?.semantic) {
        scope = { status: "loading", metrics: null };
      }
      const rebuild = visible.length !== directions.length
        || visible.some(({ id }, index) => directions[index].id !== id);
      const changed = rebuild || visible.some(({ name, terms, semantic }, index) =>
        name !== directions[index].name || terms !== directions[index].terms || semantic !== directions[index].semantic);
      if (changed || !authenticated) {
        counts = {};
        todayCounts = {};
        membershipStatuses = {};
      }
      directions = visible;
      selectedId = target?.id ?? null;
      signedIn = authenticated;
      canSelect = selectable;
      loading = pending;
      if (rebuild) rebuildControls();
      render();
    },

    update({ scopeLabel, metrics: nextMetrics, status, allTotal: total, counts: nextCounts,
             allToday: today, todayCounts: nextTodayCounts, membershipStatuses: nextMembershipStatuses, coverage }) {
      scope = { scopeLabel, metrics: nextMetrics, status, coverage };
      counts = signedIn ? nextCounts ?? {} : {};
      todayCounts = signedIn ? nextTodayCounts ?? {} : {};
      membershipStatuses = signedIn ? nextMembershipStatuses ?? {} : {};
      if (total !== undefined) allTotal = total;
      if (today !== undefined) allToday = today;
      render();
    },
  };
}
