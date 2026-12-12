import { SUPABASE_URL } from "./config.js?v=20261212b";
import { requestSupabaseRows } from "./research-directions-api.js?v=20261212e";

const COPY = {
  en: {
    all: "All arXiv", loading: "Loading trend analyses…",
    directionsLoading: "Waiting for your research directions…",
    directionsFailed: "Retry loading your research directions in the sidebar to see your analyses.",
    failed: "Could not load trend analyses.", retry: "Retry",
    pending: "Waiting for the next daily analysis.",
    pendingSemantic: "The trend report will appear after the last two 30-day periods are classified.",
    noData: "No matching papers in either 30-day period.",
    periods: "Papers in the latest 30 days: {recent} · previous 30 days: {previous}",
    through: "Data through {date}", sources: "Reference papers",
  },
  zh: {
    all: "全部 arXiv", loading: "正在加载趋势分析…",
    directionsLoading: "正在读取你的研究方向…",
    directionsFailed: "请在侧栏重试加载研究方向，以查看对应的趋势分析。",
    failed: "趋势分析加载失败。", retry: "重试",
    pending: "等待下一次每日分析。",
    pendingSemantic: "最近两个 30 天周期的论文归类完成后会生成趋势报告。",
    noData: "两个 30 天周期内均无匹配论文。",
    periods: "最近 30 天 {recent} 篇 · 上一个 30 天 {previous} 篇",
    through: "数据截至 {date}", sources: "参考论文",
  },
};

const ARXIV_ID = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})$/i;
const FIELDS = "scope_key,direction_id,direction_updated_at,window_end,model,payload";
const PAGE_SIZE = 100;
const REVALIDATE_AFTER = 5 * 60_000;

async function listResearchTrendAnalyses(ownerId, { directionIds, signal }) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/research_trend_analyses`);
  url.searchParams.set("select", FIELDS);
  if (!ownerId) {
    url.searchParams.set("scope_key", "eq.arxiv");
    return requestSupabaseRows(url, { signal });
  }

  const analyses = [];
  for (let offset = 0; offset < directionIds.length; offset += PAGE_SIZE) {
    const ids = directionIds.slice(offset, offset + PAGE_SIZE);
    url.searchParams.set("scope_key", `in.(${ids.join(",")})`);
    analyses.push(...await requestSupabaseRows(url, { ownerId, signal }));
  }
  return analyses;
}

export function createResearchTrends({ root, content, language, membershipFor = () => null }) {
  const document = root.ownerDocument;
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  let snapshot = { ownerId: null, directions: [] };
  let request;

  function reportCard(direction, report, strings, locale, format) {
    const card = element("article", "", "trend-report");
    card.append(element("h3", direction.name));
    if (!report) {
      card.append(element("p", direction.semantic_enabled ? strings.pendingSemantic : strings.pending, "trend-report-meta"));
      return card;
    }

    const { payload, window_end: windowEnd, model } = report;
    const metadata = [strings.through.replace("{date}", windowEnd)];
    if (payload.status === "ready" && model) metadata.push(model);
    card.append(element("p", metadata.join(" · "), "trend-report-meta"));
    if (payload.status === "no_data") {
      card.append(element("p", strings.noData));
      return card;
    }
    const periods = strings.periods.replace("{recent}", format(payload.recent_count))
      .replace("{previous}", format(payload.previous_count));
    card.append(element("p", periods, "trend-report-periods"));
    const localized = value => value?.[locale] || value?.en || value?.zh;
    card.append(element("p", localized(payload.summary), "trend-report-summary"));
    if (Array.isArray(payload.findings) && payload.findings.length) {
      const findings = element("ul", "", "trend-report-findings");
      for (const finding of payload.findings) {
        const text = localized(finding);
        if (typeof text === "string" && text) findings.append(element("li", text));
      }
      card.append(findings);
    }
    const sources = Array.isArray(payload.sources)
      ? payload.sources.filter(source => typeof source?.id === "string" && ARXIV_ID.test(source.id) && source.title)
      : [];
    if (sources.length) {
      const details = element("details", "", "trend-report-sources");
      const list = element("ul");
      for (const source of sources) {
        const item = element("li");
        const link = element("a", source.title);
        link.href = `https://arxiv.org/abs/${source.id}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        item.append(link);
        if (source.published) item.append(element("time", source.published, "trend-report-source-date"));
        list.append(item);
      }
      details.append(element("summary", strings.sources), list);
      card.append(details);
    }
    return card;
  }

  function render() {
    const locale = language() === "zh" ? "zh" : "en";
    const strings = COPY[locale];
    const { directions, selectedId, ownerId, listStatus } = snapshot;
    const waiting = ownerId && listStatus !== "ready";
    const loading = waiting ? listStatus !== "failed" : request?.status === "loading";
    content.setAttribute("aria-busy", String(Boolean(loading)));
    if (waiting || request?.status !== "ready") {
      const message = waiting
        ? strings[listStatus === "failed" ? "directionsFailed" : "directionsLoading"]
        : strings[request?.status === "failed" ? "failed" : "loading"];
      const notice = element("p", message, "trend-report-status");
      notice.setAttribute("role", "status");
      if (waiting || request?.status !== "failed") {
        content.replaceChildren(notice);
      } else {
        const retry = element("button", strings.retry, "trend-report-retry");
        retry.type = "button";
        retry.addEventListener("click", () => { request = undefined; refresh(); });
        content.replaceChildren(notice, retry);
      }
      return;
    }

    const numberFormat = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US");
    const format = count => Number.isInteger(count) && count >= 0 ? numberFormat.format(count) : "—";
    const visible = directions.length
      ? directions.filter(direction => !selectedId || direction.id === selectedId)
      : [{ id: "arxiv", name: strings.all }];
    content.replaceChildren(...visible.map(direction => {
      const report = request.rows.get(direction.id);
      const current = (direction.id === "arxiv" && report?.direction_id === null) ||
        (report?.direction_id === direction.id && report.direction_updated_at === direction.updated_at);
      const membership = direction.semantic_enabled ? membershipFor(direction.id)?.data : null;
      const outdated = membership?.window_end && membership.window_end === report?.window_end &&
        membership.window_revision !== report?.payload?.window_revision;
      const valid = current && !outdated && ["no_data", "ready"].includes(report.payload?.status);
      return reportCard(direction, valid ? report : null, strings, locale, format);
    }));
  }

  function clear() {
    request?.controller.abort();
    request = undefined;
  }

  function refresh() {
    if (root.hidden) return;
    const { ownerId, directions, listStatus } = snapshot;
    if (ownerId && listStatus !== "ready") {
      clear();
      render();
      return;
    }
    const key = JSON.stringify([ownerId, directions.map(row => [row.id, row.updated_at])]);
    if (request?.key === key) {
      render();
      return;
    }
    clear();
    const pending = { key, controller: new AbortController(), started: Date.now(), status: "loading" };
    request = pending;
    render();
    void listResearchTrendAnalyses(directions.length ? ownerId : null, {
      directionIds: directions.map(row => row.id), signal: pending.controller.signal,
    })
      .then(rows => {
        if (request !== pending) return;
        pending.rows = new Map(rows.map(row => [row.scope_key, row]));
        pending.status = "ready";
        render();
      })
      .catch(() => {
        if (request !== pending) return;
        pending.status = "failed";
        render();
      });
  }

  return {
    setDirections(next) { snapshot = next; refresh(); },
    revalidate() {
      if (request && Date.now() - request.started >= REVALIDATE_AFTER) {
        clear();
        refresh();
      }
    },
    setVisible(visible) {
      if (root.hidden === !visible) return;
      root.hidden = !visible;
      if (visible) refresh();
      else {
        clear();
        content.replaceChildren();
      }
    },
  };
}
