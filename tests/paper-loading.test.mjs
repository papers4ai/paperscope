import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createPaperCollection } from "../frontend/assets/js/paper-loading.js";
import { beijingDateKey, paperPublicationDay, summarizePaperScope } from "../frontend/assets/js/personal-dashboard.js";

test("a completed recent shard is shown while its neighbour is still pending", async () => {
  let finishSlow;
  const slow = new Promise(resolve => { finishSlow = resolve; });
  const requests = [];
  const changes = [];
  const collection = createPaperCollection({
    plan: () => [{ label: 2026, paths: ["recent", "slow"] }, { label: 2025, paths: ["old"] }],
    fetchShard(path) { requests.push(path); return path === "slow" ? slow : [path]; },
    merge: (existing, newRows) => [...existing, ...newRows],
  });
  const foreground = collection.load(state => changes.push(state));
  await new Promise(setImmediate);
  assert.deepEqual(changes.at(-1).rows, ["recent"]);
  assert.equal(changes.at(-1).status, "loading");
  assert.deepEqual(requests, ["recent", "slow"]);
  finishSlow(["slow"]);
  assert.deepEqual(await foreground, ["recent", "slow"]);
  await new Promise(setImmediate);
  assert.deepEqual(collection.getState().rows, ["recent", "slow", "old"]);
  assert.equal(collection.getState().status, "ready");
});

test("partial collections retry only failed shards", async () => {
  const requests = [];
  let lastShardAvailable = false;
  const collection = createPaperCollection({
    plan: () => [{ paths: ["recent", "older"] }],
    fetchShard(path) {
      requests.push(path);
      if (path === "older" && !lastShardAvailable) throw new Error("offline");
      return [path];
    },
    merge: (existing, newRows) => [...existing, ...newRows],
  });
  assert.deepEqual(await collection.load(), ["recent"]);
  assert.equal(collection.getState().status, "partial");
  lastShardAvailable = true;
  assert.equal((await collection.retry()).status, "ready");
  assert.deepEqual(requests, ["recent", "older", "older"]);
});

function openPersonalFeed({ preview, recentPreview, archiveRows, publishedStats, dailyFeed, membership, archive: suppliedArchive }) {
  const app = readFileSync(new URL("../frontend/assets/js/app.js", import.meta.url), "utf8");
  const loader = app.slice(app.indexOf("let paperViewGeneration = 0;"), app.indexOf("// ========== CCF Deadlines"));
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), { replaceChildren() {} }));
    return elements.get(id);
  };
  const archive = suppliedArchive ?? {
    loads: 0,
    async load(onUpdate) {
      this.loads++;
      onUpdate({ rows: archiveRows.slice(0, 1), status: "loading" });
    },
    getState() { return this.loads ? { rows: archiveRows, status: "ready" } : { rows: [], status: "loading" }; },
  };
  const results = [];
  const updates = [];
  const dailyRequests = [];
  const reports = [];
  let selected = null;
  const directions = [{ id: "robotics", name: "Robotics", keywords: ["robot"], semantic_enabled: !!membership }];
  const box = {
    $: element, getFeedCollection: () => archive, state: { mode: "feed", year: "",
      paperType: [], sortBy: "published_at" },
    document: { body: { classList: { remove() {}, add() {} } } }, paperPage: 0, paperLoadStatus: "ready", _paperListFull: [],
    currentLang: "en",
    researchDirections: {
      showInView() {}, reportResults: report => reports.push(report), hasSelection: () => selected !== null,
    },
    personalDashboard: { setDirections() {}, update: view => updates.push(view) },
    personalTrends: { setDirections() {}, setVisible() {} },
    researchMemberships: { setDirections() {}, get: id => id === "robotics" ? membership ?? null : null },
    createDirectionMatcher: keywords => row => keywords.some(keyword => row.title?.includes(keyword)),
    paperPreviewCache: new Map([["feed", preview]]),
    loadPaperPreview: async key => key === "feed:recent" ? recentPreview : preview,
    loadPaperIndex: async () => publishedStats && {
      feed_stats: publishedStats,
      feed_daily: dailyFeed && { file: "daily.json", start: "2026-12-11", end: "2026-12-13" },
    },
    fetchPaperShard: async path => { dailyRequests.push(path); return dailyFeed; },
    beijingDateKey: () => beijingDateKey("2026-12-12T09:00:00Z"), paperPublicationDay,
    stopDdlTicker() {}, stopDdlRefresh() {}, removeLoadingMoreBanner() {}, showLoadingMoreBanner() {},
    applyFeedFilters: (rows, semantic) => selected
      ? rows.filter(semantic ? semantic.matches : row => row.title?.includes("robot")) : rows,
    _dedupeById: rows => [...new Map(rows.map(row => [row.id, row])).values()],
    render: rows => {
      box._paperListFull = Array.from(rows);
      results.push(box._paperListFull.map(row => row.id));
    },
    summarizePaperScope, setTimeout, esc: String,
  };
  runInNewContext(loader, box);
  function select(id) {
    selected = id;
    box.setDashboardDirections({ directions, selectedId: selected });
    return box.reload();
  }
  return { box, select, archive, results, updates, dailyRequests, reports, element };
}

test("paper list opens the preview and waits for an archive action", async () => {
  const { box, archive, results, updates, element } = openPersonalFeed({
    preview: [{ id: "recent" }],
    archiveRows: [{ id: "old" }],
    publishedStats: { total: 55, years: [{ year: 2026, count: 55 }] },
  });
  await box.reload();
  assert.deepEqual(results, [["recent"]]);
  assert.equal(archive.loads, 0);
  assert.equal(element("#paper-preview").hidden, false);
  assert.equal(updates.at(-1).metrics.total, 55);
  assert.equal(updates.at(-1).status, "ready");

  element("#paper-load-history").dispatchEvent(new Event("click"));
  await new Promise(setImmediate);
  assert.equal(archive.loads, 1);
  assert.deepEqual(results, [["recent"], ["old"], ["old"]]);
  assert.equal(element("#paper-preview").hidden, true);
});

test("semantic directions wait for classification and use its accepted papers and counts", async () => {
  const membership = { status: "pending", data: null, matches: row => row.id === "accepted" };
  const { select, box, archive, results, updates } = openPersonalFeed({
    preview: [], membership,
    archiveRows: [{ id: "accepted", title: "Automatic surgical suturing", published: "2026-12-12" },
                  { id: "rejected", title: "Using robot as a product name", published: "2026-12-12" }],
    publishedStats: { total: 2, years: [{ year: 2026, count: 2 }], recent_by_date: { "2026-12-12": 2 } },
  });
  await select("robotics");
  assert.equal(archive.loads, 0);
  assert.equal(updates.at(-1).metrics, null);
  assert.equal(updates.at(-1).status, "classifying");
  assert.equal(updates.at(-1).counts.robotics, undefined);

  membership.status = "partial";
  membership.data = { total: 1, years: [{ year: 2026, count: 1 }],
    today_date: "2026-12-12", today_total: 2, today_count: 1 };
  await box.reload();
  assert.deepEqual(results.at(-1), ["accepted"]);
  assert.equal(updates.at(-1).status, "classifying");
  assert.equal(updates.at(-1).counts.robotics, 1);
  assert.equal(updates.at(-1).todayCounts.robotics, 1);
});

test("new directions show a labeled local preview until the first saved decision", async () => {
  const membership = { status: "pending", data: null };
  const hit = { id: "2612.12345", title: "A robot study", published: "2026-12-12" };
  const { select, box, updates, results, archive } = openPersonalFeed({
    preview: [], membership, recentPreview: [hit], archiveRows: [],
  });
  await select("robotics");
  assert.equal(archive.loads, 0);
  assert.deepEqual(results.at(-1), [hit.id]);
  assert.equal(updates.at(-1).membershipStatuses.robotics, "preview");
  membership.status = "ready";
  membership.matches = () => false;
  membership.data = { total: 0, years: [] };
  await box.reload({ preservePage: true });
  assert.deepEqual(results.at(-1), []);
});

test("keyword preview expands even with no recent hits and can search the archive", async () => {
  const older = { id: "2611.00001", title: "A robot study", published: "2026-11-10" };
  const historical = { id: "2401.00001", title: "Older robot study", published: "2024-01-10" };
  const { select, element, results, updates, box } = openPersonalFeed({
    preview: [older], recentPreview: [], archiveRows: [older, historical],
    membership: { status: "pending", data: null },
  });
  await select("robotics");
  assert.deepEqual(results.at(-1), [older.id]);
  assert.equal(updates.at(-1).counts.robotics, 1);
  element("#paper-load-history").dispatchEvent(new Event("click"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(results.at(-1), [older.id, historical.id]);
  assert.equal(updates.at(-1).counts.robotics, 2);
  assert.equal(element("#paper-preview").hidden, true);
});

test("confirmed recent matches appear before the archive is needed", async () => {
  const accepted = { id: "accepted", title: "Mammography screening", published: "2026-12-12" };
  const previous = { id: "older", title: "Early diagnosis", published: "2026-03-01" };
  const membership = {
    status: "partial",
    data: { total: 1, priority_complete: true, years: [{ year: 2026, count: 1 }] },
    matches: row => row.id === accepted.id || row.id === previous.id,
  };
  const { select, box, archive, results, updates } = openPersonalFeed({
    preview: [], membership, recentPreview: [accepted], archiveRows: [accepted, previous],
    publishedStats: { total: 2, years: [{ year: 2026, count: 2 }] },
  });
  await select("robotics");
  assert.equal(archive.loads, 0);
  assert.deepEqual(results.at(-1), ["accepted"]);
  assert.equal(updates.at(-1).status, "backfilling");
  assert.equal(updates.at(-1).membershipStatuses.robotics, "backfilling");

  membership.data = { ...membership.data, total: 2, years: [{ year: 2026, count: 2 }] };
  box.paperPage = 1;
  await box.reload({ preservePage: true });
  assert.equal(archive.loads, 1);
  assert.deepEqual(results.at(-1), ["accepted", "older"]);
  assert.equal(box.paperPage, 1);
});

test("same-view backfill keeps confirmed matches through a delayed failed archive update", async () => {
  const recent = { id: "recent-match", published: "2026-12-12" };
  const older = { id: "kept-history", published: "2026-01-03" };
  const removed = { id: "removed-match", published: "2026-01-02" };
  const unrelated = { id: "unrelated", published: "2025-01-01" };
  const rows = [recent, older, removed];
  let accepted = new Set(rows.map(row => row.id));
  const membership = {
    status: "partial", matches: row => accepted.has(row.id),
    data: { total: 3, priority_complete: true, years: [{ year: 2026, count: 3 }] },
  };
  const delayed = Promise.withResolvers();
  let state = { status: "ready", rows };
  const archive = {
    load(update) {
      update(state);
      return state.status === "loading" ? delayed.promise : Promise.resolve();
    },
    getState: () => state,
  };
  const { select, box, results, reports } = openPersonalFeed({
    preview: [], membership, recentPreview: [recent], archive,
    publishedStats: { total: 4, years: [{ year: 2026, count: 3 }, { year: 2025, count: 1 }] },
  });
  await select("robotics");
  assert.deepEqual(results[0], [recent.id]);
  assert.deepEqual(results.at(-1), rows.map(row => row.id));

  const rendered = results.length;
  accepted = new Set([recent.id, older.id, "still-loading"]);
  state = { status: "loading", rows: [unrelated] };
  const refresh = box.reload({ preservePage: true });
  await new Promise(setImmediate);
  assert.deepEqual(results.slice(rendered), [[recent.id, older.id]]);
  assert.equal(reports.at(-1).backfilling, true);
  assert.equal(reports.at(-1).semantic, true);

  state = { status: "partial", rows: [unrelated] };
  delayed.resolve();
  await refresh;
  assert.deepEqual(results.at(-1), [recent.id, older.id]);
  assert.equal(reports.at(-1).status, "partial");
  assert.equal(reports.at(-1).semantic, false);
});

test("today's topic badges use complete compact data without opening the archive", async () => {
  const papers = [
    { title: "robot motion", published: "2026-12-12" },
    { title: "text analysis", published: "2026-12-12" },
    { title: "robot sensing", published: "2026-12-11" },
  ];
  for (const complete of [true, false]) {
    const { select, archive, updates, dailyRequests } = openPersonalFeed({
      preview: [{ id: "recent", published: "2026-12-12" }],
      archiveRows: [],
      publishedStats: { total: 55, years: [{ year: 2026, count: 55 }], recent_by_date: { "2026-12-12": 2 } },
      dailyFeed: complete ? papers : papers.slice(0, 1),
    });
    await select(null);
    await new Promise(setImmediate);
    assert.equal(archive.loads, 0);
    assert.deepEqual(dailyRequests, ["data/daily.json"]);
    assert.equal(updates.at(-1).allToday, 2);
    assert.equal(updates.at(-1).todayCounts.robotics, complete ? 1 : undefined);
  }
});

test("choosing a topic updates paper results and scope statistics together", async () => {
  const { box, select, archive, results, updates, element } = openPersonalFeed({
    preview: [{ id: "recent" }],
    archiveRows: [
      { id: "match-current", title: "robot motion", year: 2026 },
      { id: "non-match", title: "text analysis", year: 2026 },
      { id: "match-old", title: "robot sensing", year: 2024 },
    ],
    publishedStats: { total: 3, years: [{ year: 2024, count: 1 }, { year: 2026, count: 2 }] },
  });
  await box.reload();
  await select("robotics");
  assert.equal(archive.loads, 1);
  assert.deepEqual(results.at(-1), ["match-current", "match-old"]);
  assert(updates.some(view => view.status === "loading" && view.metrics?.total === 1));
  assert.equal(updates.at(-1).metrics.total, 2);
  assert.equal(updates.at(-1).allTotal, 3);
  assert.equal(updates.at(-1).counts.robotics, 2);
  assert.equal(element("#paper-preview").hidden, true);

  box.state.mode = "trending";
  await box.reload();
  assert.equal(element("#paper-list").hidden, true);
  assert.equal(element("#dashboard").hidden, false);
  assert.equal(updates.at(-1).metrics.total, 2);

  box.state.mode = "feed";
  await select(null);
  assert.equal(updates.at(-1).metrics.total, 3);
  assert.deepEqual(results.at(-1), ["recent"]);
});
