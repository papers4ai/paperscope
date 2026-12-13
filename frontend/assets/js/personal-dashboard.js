import { createResearchLogo, normalizeResearchLogo } from "./research-logos.js?v=20261212g";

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
    classifyingRecentProgress: "AI has classified {classified} of {total} recent papers.",
    backfillingProgress: "Older papers are being classified. {classified} of {total} indexed arXiv papers are complete.",
    refreshingMatches: "Showing saved matches while {count} revised papers are checked again.",
    backfilling: "Backfilling history. The latest seven days are complete.",
    classificationError: "Could not load AI classification results.",
    topicLoading: "Loading AI matches",
    topicPending: "Waiting for AI matching",
    topicPreview: "Recent keyword preview",
    topicPreliminary: "Includes preliminary matches",
    topicPartial: "AI matching in progress",
    topicBackfilling: "Backfilling history",
    topicError: "AI matches unavailable",
    topicHistory: "Historical count pending",
    chartLabel: "Publications by year",
    chartLegend: "Compare research directions",
    chartOverlap: "Segments show direction matches, which can overlap. The number on the right is the deduplicated arXiv total.",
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
    classifyingRecentProgress: "近期论文已归类 {classified} / {total} 篇。",
    backfillingProgress: "正在补齐历史论文，累计已归类 {classified} / {total} 篇。",
    refreshingMatches: "正在复查 {count} 篇有改动的论文，已有匹配结果会继续显示。",
    backfilling: "正在补齐历史，最近 7 天已完成归类。",
    classificationError: "无法加载 AI 归类结果。",
    topicLoading: "正在加载 AI 匹配结果",
    topicPending: "等待 AI 匹配",
    topicPreview: "近期关键词初筛",
    topicPreliminary: "含初筛结果",
    topicPartial: "AI 匹配进行中",
    topicBackfilling: "正在补齐历史",
    topicError: "AI 匹配结果暂不可用",
    topicHistory: "等待历史统计",
    chartLabel: "各年发表量",
    chartLegend: "按研究方向对比",
    chartOverlap: "各色段为方向匹配量，同一篇可计入多个方向。右侧为去重后的 arXiv 总量。",
    chartEmpty: "暂无发表年份数据。",
    chartLoading: "正在加载发表年份数据…",
  },
};

const DAY = 86_400_000;
const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v(\d+))?$/i;
const METRICS = ["total", "recent7", "recent30"];
const TOPIC_TONES = ["indigo", "emerald", "rose"];
const EXTRA_CHART_TONES = ["amber", "blue", "violet", "teal", "orange", "lime", "pink", "cyan"];
const LOGO_TONES = new Map([
  ["heart-pulse", "rose"], ["microscope", "rose"], ["dna", "rose"],
  ["robot", "emerald"], ["leaf", "emerald"], ["satellite", "emerald"],
  ["brain", "indigo"], ["orbit", "indigo"], ["network", "indigo"],
]);
const TOPIC_STATUS = {
  preview: "topicPreview", preliminary: "topicPreliminary", loading: "topicLoading", pending: "topicPending", partial: "topicPartial",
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

function topicTone(direction) {
  if (!direction) return "slate";
  const logoTone = LOGO_TONES.get(direction.logo);
  if (logoTone) return logoTone;
  const hash = Array.from(direction.id).reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0);
  return TOPIC_TONES[hash % TOPIC_TONES.length];
}

function chartTones(directions) {
  const tones = new Map(directions.map(direction => [direction.id, topicTone(direction)]));
  const used = new Set();
  const available = EXTRA_CHART_TONES.values();
  for (const [id, tone] of tones) {
    if (!used.has(tone)) used.add(tone);
    else tones.set(id, available.next().value ?? tone);
  }
  return tones;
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

function countsByYear(rows) {
  return new Map((rows ?? []).filter(row => validYear(row?.year) !== null && isCount(row.count))
    .map(({ year, count }) => [Number(year), count]));
}

export function createPersonalDashboard({
  navigation, cards, metrics, chart, chartLegend, chartNote, scopeTitle, scopeStatus, language, onSelect,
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
    const heading = create("span", "personal-topic-heading");
    const emblem = create("span", "personal-topic-emblem");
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
    heading.append(emblem, label);
    element.append(heading, numbers, keywords, status);

    const prefix = `${cards.id || "personal-topic-cards"}-${index}`;
    label.id = prefix + "-title";
    total.id = prefix + "-total";
    daily.id = prefix + "-daily";
    keywords.id = prefix + "-keywords";
    status.id = prefix + "-status";
    element.setAttribute("aria-labelledby", label.id);
    element.setAttribute("aria-describedby", [total.id, daily.id, keywords.id, status.id].join(" "));
    return { element, emblem, label, value, unit, daily, keywords, status };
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
  let yearsByTopic = {};
  let scope = { status: "loading", metrics: null };
  let controls = [];
  let chartSignature;
  const expandedYears = new Set();

  const directionStatus = create("span", "personal-topic-state");
  directionStatus.setAttribute("role", "status");
  scopeStatus.setAttribute("aria-live", "polite");
  chart.setAttribute("role", "group");
  const metricCards = METRICS.map(key => {
    const entry = stat(create("div", "personal-metric"));
    entry.element.dataset.key = key;
    return entry;
  });
  metrics.replaceChildren(...metricCards.map(({ element }) => element));

  function rebuildControls() {
    controls = [null, ...directions.map(({ id }) => id)].map((id, index) => {
      const tab = button("domain-tab personal-topic-tab");
      const tabIcon = create("span", "personal-topic-tab-icon");
      const tabLabel = create("span", "personal-topic-tab-label");
      tab.append(tabIcon, tabLabel);
      const legend = button("personal-trend-key");
      const swatch = create("span", "personal-trend-swatch");
      swatch.setAttribute("aria-hidden", "true");
      const legendLabel = create("span", "personal-trend-key-label");
      legend.append(swatch, legendLabel);
      const card = topicCard(index);
      for (const control of [tab, card.element, legend]) {
        control.dataset.directionId = id ?? "";
        control.addEventListener("click", () => {
          if (!control.disabled) onSelect(id);
        });
      }
      if (id === null) card.element.dataset.key = "total";
      return { id, tab, tabIcon, tabLabel, card, legend, legendLabel };
    });
    navigation.replaceChildren(...controls.map(({ tab }) => tab), directionStatus);
    cards.replaceChildren(...controls.map(({ card }) => card.element));
    chartLegend.replaceChildren(...controls.map(({ legend }) => legend));
  }

  function bar(count, max) {
    const track = create("span", "personal-trend-track");
    track.setAttribute("aria-hidden", "true");
    const fill = create("span", "personal-trend-fill");
    fill.style.width = `${isCount(count) ? count / max * 100 : 0}%`;
    track.append(fill);
    return track;
  }

  function renderChart(strings, format, tones) {
    chart.setAttribute("aria-label", strings.chartLabel);
    chartLegend.setAttribute("aria-label", strings.chartLegend);
    chartLegend.hidden = !directions.length;
    const totals = countsByYear(scope.metrics?.years);
    // The saved series cover the archive. Use the active scope on filtered views.
    const compare = selectedId === null && !scope.filtered;
    const series = compare ? directions.filter(({ id }) => Array.isArray(yearsByTopic[id]))
      .map(direction => ({ direction, years: countsByYear(yearsByTopic[direction.id]) })) : [];
    const keys = new Set(totals.keys());
    for (const { years } of series) for (const year of years.keys()) keys.add(year);
    const years = [...keys].sort((a, b) => a - b);
    const emptyText = ["loading", "classifying", "backfilling"].includes(scope.status) ? strings.chartLoading : strings.chartEmpty;
    const signature = JSON.stringify([
      strings.chartLabel, selectedId, years.length ? null : emptyText, [...totals],
      series.map(({ direction, years }) => [
        direction.id, direction.name, tones.get(direction.id), membershipStatuses[direction.id], [...years],
      ]),
    ]);
    if (signature === chartSignature) return;
    chartSignature = signature;
    chartNote.hidden = !series.length;
    chartNote.textContent = series.length ? strings.chartOverlap : "";

    if (!years.length) {
      const empty = create("p", "personal-trend-empty");
      empty.textContent = emptyText;
      chart.replaceChildren(empty);
      return;
    }
    const breakdown = years.map(year => {
      const counts = series.map(({ direction, years: directionYears }) => {
        const status = membershipStatuses[direction.id];
        const count = directionYears.get(year) ?? (status === "preview" || status === "preliminary" || status === "partial" || status === "backfilling" ? null : 0);
        return { direction, count };
      });
      return { year, counts, total: counts.reduce((sum, { count }) => sum + (count ?? 0), 0) };
    });
    const max = Math.max(1, ...(series.length ? breakdown.map(({ total }) => total) : totals.values()));
    const rows = breakdown.map(({ year, counts, total }) => {
      const yearLabel = create("span", "personal-trend-year");
      yearLabel.textContent = String(year);
      const countLabel = create("span", "personal-trend-count");
      countLabel.textContent = format(totals.get(year));
      if (series.length) {
        const group = create("details", "personal-trend-year-group");
        group.open = expandedYears.has(year);
        group.addEventListener("toggle", () => {
          if (group.open) expandedYears.add(year);
          else expandedYears.delete(year);
        });
        const summary = create("summary", "personal-trend-row personal-trend-summary");
        const track = create("span", "personal-trend-track");
        track.setAttribute("aria-hidden", "true");
        const segments = create("span", "personal-trend-segments");
        segments.style.width = `${total / max * 100}%`;
        track.append(segments);
        countLabel.title = `${strings.all} · ${countLabel.textContent}`;
        summary.append(yearLabel, track, countLabel);
        const details = create("div", "personal-trend-breakdown");
        for (const { direction, count } of counts) {
          const tone = tones.get(direction.id);
          if (count > 0) {
            const segment = create("span", "personal-trend-fill");
            segment.dataset.tone = tone;
            segment.title = `${direction.name} · ${format(count)}`;
            segment.style.width = `${count / total * 100}%`;
            segments.append(segment);
          }
          const detail = create("div", "personal-trend-detail");
          detail.dataset.tone = tone;
          const swatch = create("span", "personal-trend-swatch");
          swatch.setAttribute("aria-hidden", "true");
          const label = create("span", "personal-trend-detail-name");
          label.textContent = direction.name;
          const value = create("span", "personal-trend-count");
          value.textContent = format(count);
          detail.append(swatch, label, value);
          details.append(detail);
        }
        group.append(summary, details);
        return group;
      }
      const row = create("div", "personal-trend-row");
      row.append(yearLabel, bar(totals.get(year), max), countLabel);
      return row;
    });
    chart.replaceChildren(...rows);
  }

  function render() {
    const locale = typeof language === "function" ? language() : language;
    const strings = COPY[locale] || COPY.en;
    const numberFormat = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US");
    const format = value => isCount(value) ? numberFormat.format(value) : "—";
    const tones = chartTones(directions);

    directionStatus.hidden = !signedIn || !loading;
    directionStatus.textContent = directionStatus.hidden ? "" : strings.directionsLoading;
    controls.forEach(({ id, tab, tabIcon, tabLabel, card, legend, legendLabel }, index) => {
      const direction = id === null ? null : directions[index - 1];
      const label = direction?.name ?? strings.all;
      const selected = id === selectedId;
      const count = id === null ? allTotal : (Object.hasOwn(counts, id) ? counts[id] : null);
      const today = id === null ? allToday : (Object.hasOwn(todayCounts, id) ? todayCounts[id] : null);
      tabLabel.textContent = label;
      card.label.textContent = label;
      const logo = direction?.logo ?? "arxiv";
      if (card.logo !== logo) {
        card.logo = logo;
        card.emblem.replaceChildren(createResearchLogo(document, logo));
        tabIcon.replaceChildren(createResearchLogo(document, logo));
      }
      const tone = topicTone(direction);
      tab.dataset.tone = card.element.dataset.tone = tone;
      legend.dataset.tone = tones.get(id) ?? "slate";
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
      legendLabel.textContent = card.status.hidden ? label : `${label} · ${card.status.textContent}`;
      card.keywords.hidden = !direction?.keywords.length;
      if (card.terms !== direction?.terms) {
        card.terms = direction?.terms;
        card.keywords.replaceChildren(...(direction?.keywords ?? []).map(keyword => {
          const tag = create("span", "personal-topic-keyword");
          tag.textContent = keyword;
          return tag;
        }));
      }
      for (const control of [tab, card.element, legend]) {
        control.disabled = id !== null && (!canSelect || loading);
        control.classList.toggle("active", selected);
        control.setAttribute("aria-pressed", String(selected));
      }
    });

    const activeDirection = directions.find(({ id }) => id === selectedId);
    chart.dataset.tone = tones.get(selectedId) ?? "slate";
    scopeTitle.textContent = scope.scopeLabel || activeDirection?.name || strings.all;
    let notice = strings[scope.status] ?? "";
    if (scope.status === "loading" && scope.metrics) notice = strings.loadingWithMetrics;
    const coverage = scope.coverage;
    if (coverage?.preliminary_ids?.length) {
      const count = format(coverage.preliminary_ids.length);
      notice = locale === "zh" ? `该方向含 ${count} 篇初筛结果，等待大模型复核。`
        : `${count} preliminary matches in this direction await model review.`;
    } else if (coverage?.refreshing > 0) {
      notice = strings.refreshingMatches.replace("{count}", format(coverage.refreshing));
    } else if (scope.status === "classifying" && isCount(coverage?.priority_classified) && coverage.priority_total > 0) {
      notice = strings.classifyingRecentProgress.replace("{classified}", format(coverage.priority_classified))
        .replace("{total}", format(coverage.priority_total));
    } else if (["classifying", "backfilling"].includes(scope.status) &&
               isCount(coverage?.classified) && isCount(coverage?.corpus_total)) {
      const progress = scope.status === "backfilling" ? strings.backfillingProgress : strings.classifyingProgress;
      notice = progress.replace("{classified}", format(coverage.fresh_classified ?? coverage.classified))
        .replace("{total}", format(coverage.corpus_total));
    }
    scopeStatus.textContent = notice;
    scopeStatus.hidden = !notice;
    metrics.setAttribute("aria-busy", String(scope.status === "loading"));
    METRICS.forEach((key, index) => {
      metricCards[index].label.textContent = strings[key];
      metricCards[index].value.textContent = format(scope.metrics?.[key]);
    });
    renderChart(strings, format, tones);
  }

  rebuildControls();
  render();

  return {
    setDirections({ directions: next = [], selectedId: nextId, canSelect: selectable,
                    signedIn: authenticated, loading: pending }) {
      const visible = authenticated ? next
        .filter(direction => typeof direction?.id === "string" && direction.id && typeof direction.name === "string")
        .map(({ id, name, keywords, semantic_enabled, logo }) => {
          const savedKeywords = Array.isArray(keywords) ? keywords : [];
          return { id, name, keywords: savedKeywords, terms: JSON.stringify(savedKeywords),
                   semantic: semantic_enabled === true, logo: normalizeResearchLogo(logo) };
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
        yearsByTopic = {};
        expandedYears.clear();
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
             allToday: today, todayCounts: nextTodayCounts, membershipStatuses: nextMembershipStatuses,
             coverage, yearsByTopic: nextYearsByTopic, filtered }) {
      scope = { scopeLabel, metrics: nextMetrics, status, coverage, filtered };
      counts = signedIn ? nextCounts ?? {} : {};
      todayCounts = signedIn ? nextTodayCounts ?? {} : {};
      membershipStatuses = signedIn ? nextMembershipStatuses ?? {} : {};
      yearsByTopic = signedIn ? nextYearsByTopic ?? {} : {};
      if (total !== undefined) allTotal = total;
      if (today !== undefined) allToday = today;
      render();
    },
  };
}
