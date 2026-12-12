import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createPaperCollection } from "../frontend/assets/js/paper-loading.js";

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

test("paper list opens the preview and waits for an archive action", async () => {
  const app = readFileSync(new URL("../frontend/assets/js/app.js", import.meta.url), "utf8");
  const loader = app.slice(app.indexOf("let feedTotal = 0;"), app.indexOf("// ========== CCF Deadlines"));
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), { replaceChildren() {} }));
    return elements.get(id);
  };
  const preview = [{ id: "recent" }];
  const archive = {
    loads: 0,
    async load() { this.loads++; },
    getState() { return { rows: [{ id: "old" }], status: "ready" }; },
  };
  const results = [];
  const box = {
    $: element, getFeedCollection: () => archive, state: { mode: "feed", domain: "all", year: "",
      paperType: [], sortBy: "published_at" },
    document: { body: { classList: { remove() {} } } }, paperPage: 0, paperLoadStatus: "ready",
    currentLang: "en", researchDirections: { showInView() {}, reportResults() {}, hasSelection: () => false },
    paperPreviewCache: new Map([["feed", preview]]), loadPaperPreview: async () => preview,
    stopDdlTicker() {}, stopDdlRefresh() {}, removeLoadingMoreBanner() {}, showLoadingMoreBanner() {},
    applyFeedFilters: rows => rows, render: rows => results.push(rows[0]?.id),
    publishedTaskCounts: {}, esc: String,
  };
  runInNewContext(loader, box);
  await box.reload();
  assert.deepEqual(results, ["recent"]);
  assert.equal(archive.loads, 0);
  assert.equal(element("#paper-preview").hidden, false);

  element("#paper-load-history").dispatchEvent(new Event("click"));
  await new Promise(setImmediate);
  assert.equal(archive.loads, 1);
  assert.deepEqual(results, ["recent", "old"]);
  assert.equal(element("#paper-preview").hidden, true);
});
