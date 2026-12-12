import assert from "node:assert/strict";
import { test } from "node:test";
import {
  beijingDateKey, createPersonalDashboard, paperPublicationDay, summarizePaperScope,
} from "../frontend/assets/js/personal-dashboard.js";

class Element extends EventTarget {
  constructor(ownerDocument, tagName) {
    super();
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.classes = new Set();
    this.classList = {
      toggle: (name, active) => active ? this.classes.add(name) : this.classes.delete(name),
      contains: name => this.classes.has(name),
    };
    this.text = "";
  }

  set className(value) { this.classes = new Set(value.split(" ")); }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(""); }
  set innerHTML(value) { assert.fail(`Unexpected HTML assignment: ${value}`); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.text = ""; this.children = children; }
  click() { this.dispatchEvent(new Event("click")); }
}

function mount() {
  const document = {
    createElement: tag => new Element(document, tag),
    createElementNS: (_, tag) => new Element(document, tag),
  };
  const nodes = Object.fromEntries(["navigation", "cards", "metrics", "chart", "chartLegend", "chartNote", "scopeTitle", "scopeStatus"]
    .map(id => [id, document.createElement("div")]));
  const selected = [];
  let locale = "en";
  const dashboard = createPersonalDashboard({
    ...nodes, language: () => locale, onSelect: id => selected.push(id),
  });
  return { ...nodes, dashboard, selected, changeLanguage: lang => { locale = lang; } };
}

const privateName = "<img src=x onerror=alert(1)> Tumor imaging";
const topic = { id: "topic-1", name: privateName, keywords: ["CT", "MRI"] };
const otherTopic = { id: "topic-2", name: "Robotics", keywords: ["robots"] };
const readyDirections = {
  directions: [topic, otherTopic], selectedId: null, canSelect: true, signedIn: true, loading: false,
};

function statValues(container) {
  return container.children.map(child => child.classList.contains("personal-topic-card")
    ? child.children[1].children[0].children[0].textContent : child.children[0].textContent);
}

test("counts a canonical arXiv paper once and measures valid publication dates", () => {
  const now = Date.parse("2026-12-12T00:00:00Z");
  const papers = [
    { id: "2612.12345v1", published: "2026-11-20" },
    { id: "arXiv:2612.12345v3", published: "2026-12-12" },
    { id: "https://arxiv.org/pdf/2612.12345.pdf", published: "2026-12-05" },
    { id: "2612.12346", published_at: "2026-12-04T00:00:00Z" },
    { id: "2612.12347", published: "2026-11-12", year: 2025 },
    { id: "2612.12348", published: "2026-11-11" },
    { id: "2612.12349", published: "2026-12-13" },
    { id: "2612.12350", published: "2026-02-30", year: "2024" },
    { id: "2612.12351", published: "invalid" },
    { id: "arxiv:hep-th/9901001v1", published: "invalid", published_at: "1999-01-01" },
    { id: "hep-th/9901001v2", published: "1999-01-01" },
    null,
  ];
  assert.deepEqual(summarizePaperScope(papers, now), {
    total: 8, recent7: 1, recent30: 3,
    years: [{ year: 1999, count: 1 }, { year: 2024, count: 1 }, { year: 2026, count: 5 }],
  });
  assert.deepEqual(summarizePaperScope([], now), { total: 0, recent7: 0, recent30: 0, years: [] });
});

test("the All control is always present and the private pill and card select the same id", () => {
  const { dashboard, navigation, cards, selected } = mount();
  assert.equal(cards.children.length, 1);
  assert.equal(cards.children[0].children[0].textContent, "All arXiv");
  assert.equal(cards.children[0].getAttribute("aria-pressed"), "true");
  dashboard.setDirections(readyDirections);

  const privatePill = navigation.children[1];
  const privateCard = cards.children[1];
  assert.equal(privatePill.textContent, privateName);
  assert.equal(privateCard.children[0].textContent, privateName);
  assert.equal(privateCard.getAttribute("aria-labelledby"), privateCard.children[0].children[1].id);
  assert.match(privateCard.getAttribute("aria-describedby"), /-total.*-daily.*-keywords.*-status/);
  assert.equal(privatePill.classList.contains("personal-topic-tab"), true);
  assert.equal(privateCard.classList.contains("personal-topic-card"), true);
  assert.equal(privateCard.tagName, "button");
  assert.equal(privateCard.type, "button");
  privatePill.click();
  privateCard.click();
  cards.children[0].click();
  assert.deepEqual(selected, [topic.id, topic.id, null]);

  dashboard.setDirections({ ...readyDirections, selectedId: topic.id });
  dashboard.update({ metrics: null, status: "loading", allTotal: 120 });
  assert.equal(navigation.children[1], privatePill);
  assert.equal(cards.children[1], privateCard);
  assert.equal(privateCard.getAttribute("aria-pressed"), "true");
  assert.equal(privatePill.classList.contains("active"), true);
  assert.equal(cards.children[0].getAttribute("aria-pressed"), "false");
  assert.deepEqual(statValues(cards), ["120", "—", "—"]);
});

test("updating only the logo replaces the symbol and keeps the card and its counts", () => {
  const { cards, dashboard } = mount();
  dashboard.setDirections(readyDirections);
  dashboard.update({ metrics: null, status: "ready", allTotal: 100, counts: { [topic.id]: 20 } });
  const card = cards.children[1];
  const reference = button => button.children[0].children[0].children[0].children[0].getAttribute("href");
  assert.match(reference(cards.children[0]), /#arxiv$/);
  assert.match(reference(card), /#compass$/);
  dashboard.setDirections({ ...readyDirections, directions: [{ ...topic, logo: "microscope" }, otherTopic] });
  assert.equal(cards.children[1], card);
  assert.match(reference(card), /#microscope$/);
  assert.equal(statValues(cards)[1], "20");
});

test("the daily badges distinguish known zero from unavailable counts and display private tags as text", () => {
  assert.equal(beijingDateKey("2026-12-12T15:59:59Z"), "2026-12-12");
  assert.equal(beijingDateKey("2026-12-12T16:00:00Z"), "2026-12-13");
  assert.equal(paperPublicationDay({ published: "2026-12-12" }), "2026-12-12");
  assert.equal(paperPublicationDay({ published: "2026-02-30" }), undefined);
  assert.equal(paperPublicationDay({ published_at: "2026-12-12T18:00:00Z" }), "2026-12-12");

  const { dashboard, cards, changeLanguage } = mount();
  const markupKeyword = "<img src=x onerror=alert(1)>";
  dashboard.setDirections({
    ...readyDirections, directions: [{ ...topic, keywords: [markupKeyword, "MRI"] }, otherTopic],
  });
  const [all, mine, other] = cards.children;
  const daily = card => card.children[1].children[1];
  assert.equal(daily(all).textContent, "Today —");
  assert.equal(all.children[2].hidden, true);
  assert.deepEqual(mine.children[2].children.map(tag => tag.textContent), [markupKeyword, "MRI"]);

  dashboard.update({ status: "partial", allToday: 3400, todayCounts: { [topic.id]: 0 } });
  assert.equal(daily(all).textContent, "Today +3,400");
  assert.equal(daily(all).classList.contains("has-increase"), true);
  assert.equal(daily(mine).textContent, "Today +0");
  assert.equal(daily(mine).classList.contains("has-increase"), false);
  assert.equal(daily(other).textContent, "Today —");

  changeLanguage("zh");
  dashboard.update({ status: "ready", todayCounts: { [topic.id]: 2 } });
  assert.equal(daily(mine).textContent, "今日 +2");
  dashboard.setDirections({ ...readyDirections, signedIn: false });
  assert.equal(cards.children.length, 1);
  assert.equal(daily(cards.children[0]).textContent, "今日 +3,400");
});

test("topic cards distinguish legacy history, AI matching, and semantic backfill", () => {
  const { dashboard, cards, chart, scopeStatus, changeLanguage } = mount();
  dashboard.setDirections({
    ...readyDirections,
    directions: [{ ...topic, semantic_enabled: true }, otherTopic],
    selectedId: topic.id,
  });
  const [all, mine, other] = cards.children;
  const status = card => card.children[3];
  assert.equal(status(all).hidden, true);
  assert.equal(status(mine).textContent, "Loading AI matches");
  assert.equal(status(other).textContent, "Historical count pending");
  for (const [code, message] of [
    ["pending", "Waiting for AI matching"],
    ["partial", "AI matching in progress"],
    ["backfilling", "Backfilling history"],
    ["error", "AI matches unavailable"],
  ]) {
    dashboard.update({ status: code, membershipStatuses: { [topic.id]: code }, counts: { [otherTopic.id]: 0 } });
    assert.equal(status(mine).textContent, message);
    assert.equal(status(mine).dataset.status, code);
    assert.equal(status(other).hidden, true);
  }

  changeLanguage("zh");
  dashboard.update({ status: "backfilling", membershipStatuses: { [topic.id]: "backfilling" } });
  assert.match(scopeStatus.textContent, /正在补齐历史/);
  assert.match(chart.textContent, /正在加载发表年份数据/);
  assert.equal(status(mine).textContent, "正在补齐历史");
});

test("renders provisional scoped statistics and the year chart without reinstalling controls", () => {
  const { dashboard, cards, metrics, chart, scopeTitle, scopeStatus, changeLanguage } = mount();
  dashboard.setDirections({ ...readyDirections, selectedId: topic.id });
  const original = cards.children[1];
  dashboard.update({ metrics: null, status: "loading" });
  assert.deepEqual(statValues(metrics), ["—", "—", "—"]);
  assert.match(scopeStatus.textContent, /Loading papers/);
  assert.match(chart.textContent, /Waiting/);
  assert.equal(metrics.getAttribute("aria-busy"), "true");

  const result = { total: 30, recent7: 3, recent30: 10, years: [{ year: 2026, count: 20 }, { year: 2025, count: 10 }] };
  dashboard.update({ status: "loading", metrics: result, allTotal: 400 });
  assert.deepEqual(statValues(metrics), ["30", "3", "10"]);
  assert.deepEqual(statValues(cards), ["400", "—", "—"]);
  assert.match(scopeStatus.textContent, /loaded so far/);

  changeLanguage("zh");
  dashboard.update({ scopeLabel: privateName, status: "partial", metrics: result, counts: { [topic.id]: 30 } });
  assert.equal(scopeTitle.textContent, privateName);
  assert.equal(cards.children[1], original);
  assert.equal(metrics.children[1].children[1].textContent, "近 7 天");
  assert.match(scopeStatus.textContent, /部分论文文件加载失败/);
  assert.deepEqual(statValues(cards), ["400", "30", "—"]);
  assert.equal(chart.getAttribute("aria-label"), "各年发表量");
  assert.equal(chart.children[0].classList.contains("personal-trend-row"), true);
  assert.equal(chart.children[0].children[0].textContent, "2025");
  assert.equal(chart.children[0].children[1].children[0].style.width, "50%");
  assert.equal(chart.children[1].children[1].children[0].style.width, "100%");
  assert.equal(chart.children[1].children[2].textContent, "20");
});

test("publication trends keep overlapping direction counts independent and let the legend change scope", () => {
  const { dashboard, chart, chartLegend, chartNote, selected } = mount();
  dashboard.setDirections({ ...readyDirections, directions: [{ ...topic, logo: "dna" }, { ...otherTopic, logo: "heart-pulse" }] });
  const view = {
    status: "ready",
    metrics: { years: [{ year: 2025, count: 13 }, { year: 2026, count: 20 }] },
    counts: { [topic.id]: 16, [otherTopic.id]: 9 },
    yearsByTopic: { [topic.id]: [{ year: 2026, count: 16 }], [otherTopic.id]: [{ year: 2026, count: 9 }] },
    membershipStatuses: { [otherTopic.id]: "backfilling" },
  };
  dashboard.update(view);
  assert.equal(chartLegend.hidden, false);
  assert.equal(chartLegend.children[0].getAttribute("aria-pressed"), "true");
  assert.match(chartLegend.children[2].textContent, /Backfilling history/);
  assert.equal(chartNote.hidden, false);
  assert.match(chartNote.textContent, /can overlap/);
  const [prior, latest] = chart.children;
  assert.deepEqual(prior.children[1].children.map(row => row.children[2].textContent), ["0", "—"]);
  assert.equal(latest.children[0].children[2].textContent, "20");
  assert.equal(latest.children[0].children[2].title, "All arXiv · 20");
  const segments = latest.children[0].children[1].children[0];
  assert.equal(segments.style.width, "100%");
  assert.deepEqual(segments.children.map(segment => [segment.dataset.tone, segment.style.width]),
    [["rose", "64%"], ["amber", "36%"]]);
  assert.equal(chartLegend.children[2].dataset.tone, "amber");
  assert.deepEqual(latest.children[1].children.map(row => row.children[2].textContent), ["16", "9"]);
  latest.open = true;
  latest.dispatchEvent(new Event("toggle"));
  dashboard.update(view);
  assert.strictEqual(chart.children[1], latest);
  dashboard.update({ ...view, counts: { ...view.counts, [topic.id]: 17 }, yearsByTopic: {
    ...view.yearsByTopic, [topic.id]: [{ year: 2026, count: 17 }],
  } });
  assert.equal(chart.children[1].open, true);
  assert.equal(chart.children[1].children[1].children[0].children[2].textContent, "17");
  const directionLegend = chartLegend.children[1];
  directionLegend.click();
  assert.deepEqual(selected, [topic.id]);

  dashboard.setDirections({ ...readyDirections, selectedId: topic.id });
  assert.strictEqual(chartLegend.children[1], directionLegend);
  dashboard.update({ ...view, metrics: { years: view.yearsByTopic[topic.id] } });
  assert.equal(directionLegend.getAttribute("aria-pressed"), "true");
  assert.equal(chart.children[0].children[2].textContent, "16");
  assert.equal(chartNote.hidden, true);

  dashboard.setDirections(readyDirections);
  dashboard.update({ ...view, filtered: true, metrics: { years: [{ year: 2026, count: 3 }] } });
  assert.equal(chart.children[0].children[2].textContent, "3");
  dashboard.setDirections({ ...readyDirections, signedIn: false });
  assert.equal(chartLegend.hidden, true);
  assert.equal(chartLegend.children.length, 1);
});

test("clears stale topic state on sign-out and never promotes filtered counts to the All card", () => {
  const { dashboard, navigation, cards, metrics, chart, selected, scopeTitle, scopeStatus } = mount();
  dashboard.setDirections({ ...readyDirections, selectedId: topic.id, loading: true });
  assert.equal(navigation.children[1].disabled, true);
  assert.match(navigation.children.at(-1).textContent, /Loading your directions/);
  navigation.children[1].click();
  assert.deepEqual(selected, []);
  dashboard.update({
    scopeLabel: privateName, status: "ready",
    metrics: { total: 0, recent7: 0, recent30: 0, years: [] }, counts: { [topic.id]: 0 },
  });
  assert.deepEqual(statValues(cards), ["—", "0", "—"]);
  assert.match(chart.textContent, /No publication-year data/);
  assert.equal(scopeStatus.hidden, true);

  dashboard.setDirections({ ...readyDirections, selectedId: topic.id, signedIn: false });
  assert.equal(cards.children.length, 1);
  assert.equal(scopeTitle.textContent, "All arXiv");
  assert.deepEqual(statValues(metrics), ["—", "—", "—"]);
  assert.ok(!navigation.textContent.includes(privateName));
  dashboard.update({ status: "ready", metrics: { total: 5, recent7: 1, recent30: 2, years: [] } });
  assert.deepEqual(statValues(cards), ["—"]);
  dashboard.update({ status: "preview", metrics: { total: 2, recent7: 1, recent30: 2, years: [] } });
  assert.match(scopeStatus.textContent, /recent preview/);
});
