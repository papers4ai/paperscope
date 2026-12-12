import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";

let session;
globalThis.localStorage = { getItem: () => JSON.stringify(session) };
globalThis.window = {
  __PAPERSCOPE_CONFIG__: { SUPABASE_URL: "https://mock.invalid", SUPABASE_ANON_KEY: "anon-token" },
  addEventListener() {},
};
const { createResearchTrends } = await import("../frontend/assets/js/research-trends.js?v=20261212d");
const robotics = { id: "robotics", name: "Robotics", updated_at: "2026-12-11T00:00:00.000001+00:00" };
const vision = { id: "vision", name: "Vision", updated_at: robotics.updated_at };
const owner = "account";

function report(direction, summary = "Trends this month") {
  return {
    scope_key: direction?.id ?? "arxiv", direction_id: direction?.id ?? null,
    direction_updated_at: direction?.updated_at ?? null, model: "test-model", window_end: "2026-12-11",
    payload: {
      status: "ready", summary: { en: summary, zh: "近期趋势" }, recent_count: 127, previous_count: 99,
      findings: [{ en: "A finding", zh: "一个观察" }], sources: [
        { id: "2612.01000", title: "A public paper" }, { id: "//evil.invalid", title: "Unapproved link" },
      ],
    },
  };
}

function mount(language = () => "en") {
  const document = { createElement: tag => new Node(tag) };
  class Node extends EventTarget {
    constructor(tag) {
      super();
      this.tag = tag;
      this.ownerDocument = document;
      this.children = [];
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(name, value) { this[name] = value; }
    flatten() { return [this, ...this.children.flatMap(child => child.flatten())]; }
  }
  const root = new Node("section");
  root.hidden = true;
  const content = new Node("div");
  return { content, view: createResearchTrends({ root, content, language }),
    headings: () => content.children.map(card => card.children[0]?.textContent),
    text: () => content.flatten().map(node => node.textContent || "").join(" "),
  };
}

function signedIn() {
  session = { user: { id: owner }, access_token: "owner-token", expires_at: Date.now() / 1000 + 3600 };
}

test("arXiv is the only fallback and uses the public read path", async () => {
  signedIn();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push([url.searchParams.get("scope_key"), options.headers.Authorization]);
    return Response.json([report(null)]);
  };
  const page = mount();
  page.view.setDirections({ ownerId: owner, directions: [], listStatus: "loading" });
  page.view.setVisible(true);
  assert.match(page.text(), /Waiting for your research directions/);
  assert.deepEqual(calls, []);
  page.view.setDirections({ ownerId: owner, directions: [], listStatus: "ready" });
  await setImmediate();
  assert.deepEqual(page.headings(), ["All arXiv"]);
  assert.deepEqual(calls, [["eq.arxiv", "Bearer anon-token"]]);
  assert.deepEqual(page.content.flatten().filter(node => node.tag === "a").map(node => node.href),
    ["https://arxiv.org/abs/2612.01000"]);
});

test("the same private reports support per-direction selection, language, and edits", async () => {
  signedIn();
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(url.searchParams.get("scope_key"), "in.(robotics,vision)");
    assert.equal(options.headers.Authorization, "Bearer owner-token");
    assert.equal(options.cache, "no-store");
    return Response.json([report(robotics), report(vision), report(null)]);
  };
  let language = "en";
  const page = mount(() => language);
  const both = { ownerId: owner, directions: [robotics, vision], listStatus: "ready" };
  page.view.setDirections(both);
  page.view.setVisible(true);
  await setImmediate();
  assert.deepEqual(page.headings(), ["Robotics", "Vision"]);
  language = "zh";
  page.view.setDirections({ ...both, selectedId: vision.id });
  assert.deepEqual(page.headings(), ["Vision"]);
  assert.match(page.text(), /近期趋势/);
  assert.equal(calls, 1);
  const updated = { ...vision, updated_at: "2026-12-11T00:00:00.000002+00:00" };
  page.view.setDirections({ ...both, directions: [robotics, updated], selectedId: updated.id });
  await setImmediate();
  assert.deepEqual(page.headings(), ["Vision"]);
  assert.match(page.text(), /等待下一次每日分析/);
  assert.doesNotMatch(page.text(), /近期趋势/);
});

test("signing out clears the private view and discards a late private response", async () => {
  signedIn();
  let completePrivate;
  let privateSignal;
  globalThis.fetch = (url, options) => {
    if (url.searchParams.get("scope_key") === "eq.arxiv") return Promise.resolve(Response.json([report(null)]));
    privateSignal = options.signal;
    return new Promise(resolve => { completePrivate = resolve; });
  };
  const page = mount();
  page.view.setDirections({ ownerId: owner, directions: [robotics], listStatus: "ready" });
  page.view.setVisible(true);
  await setImmediate();
  session = null;
  page.view.setDirections({ ownerId: null, directions: [], listStatus: "idle" });
  assert.equal(privateSignal.aborted, true);
  completePrivate(Response.json([report(robotics, "private analysis")]));
  await setImmediate();
  assert.deepEqual(page.headings(), ["All arXiv"]);
  assert.doesNotMatch(page.text(), /Robotics|private analysis/);
  page.view.setVisible(false);
  assert.equal(page.content.children.length, 0);
});
