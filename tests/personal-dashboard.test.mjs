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
  const document = { createElement: tag => new Element(document, tag) };
  const nodes = Object.fromEntries(["navigation", "cards", "metrics", "chart", "scopeTitle", "scopeStatus"]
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
  return container.children.map(child => child.children[0].textContent);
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
  assert.equal(cards.children[0].children[1].textContent, "All arXiv");
  assert.equal(cards.children[0].getAttribute("aria-pressed"), "true");
  dashboard.setDirections(readyDirections);

  const privatePill = navigation.children[1];
  const privateCard = cards.children[1];
  assert.equal(privatePill.textContent, privateName);
  assert.equal(privateCard.children[1].textContent, privateName);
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
  assert.equal(all.children[2].textContent, "Today —");
  assert.equal(all.children[3].hidden, true);
  assert.deepEqual(mine.children[3].children.map(tag => tag.textContent), [markupKeyword, "MRI"]);

  dashboard.update({ status: "partial", allToday: 3400, todayCounts: { [topic.id]: 0 } });
  assert.equal(all.children[2].textContent, "Today +3,400");
  assert.equal(all.children[2].classList.contains("has-increase"), true);
  assert.equal(mine.children[2].textContent, "Today +0");
  assert.equal(mine.children[2].classList.contains("has-increase"), false);
  assert.equal(other.children[2].textContent, "Today —");

  changeLanguage("zh");
  dashboard.update({ status: "ready", todayCounts: { [topic.id]: 2 } });
  assert.equal(mine.children[2].textContent, "今日 +2");
  dashboard.setDirections({ ...readyDirections, signedIn: false });
  assert.equal(cards.children.length, 1);
  assert.equal(cards.children[0].children[2].textContent, "今日 +3,400");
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
