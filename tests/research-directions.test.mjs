import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { beforeEach, test } from "node:test";

const sessionKey = "paperscope_session";
const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  removeItem: key => storage.delete(key),
  setItem: (key, value) => storage.set(key, value),
};
globalThis.window = {
  __PAPERSCOPE_CONFIG__: { SUPABASE_URL: "https://mock.invalid", SUPABASE_ANON_KEY: "mock" },
  addEventListener() {},
  confirm: () => true,
};
globalThis.Option = class {
  constructor(text, value) {
    this.text = text;
    this.value = value;
  }
};

const { onAuthStateChange } = await import("../frontend/assets/js/supabase.js?v=20261212b");
const { listResearchDirections, updateResearchDirection } = await import("../frontend/assets/js/research-directions-api.js?v=20261212d");
const { createResearchDirections } = await import("../frontend/assets/js/research-directions.js?v=20261212d");

const ownerId = "00000000-0000-4000-8000-000000000001";
const otherOwnerId = "00000000-0000-4000-8000-000000000002";
const opened = {
  id: "00000000-0000-4000-8000-000000000003",
  user_id: ownerId,
  name: "Original name",
  keywords: ["original"],
  updated_at: "2026-12-12T00:00:00.123456+00:00",
};
const latest = { ...opened, name: "Name from other tab", keywords: ["remote"], updated_at: "2026-12-12T00:00:01.123456+00:00" };

function session(id, suffix = "start") {
  return { user: { id }, access_token: `access-${suffix}`, refresh_token: `refresh-${suffix}`, expires_at: Date.now() / 1000 + 3600 };
}

function setSession(value) {
  storage.set(sessionKey, JSON.stringify(value));
}

function mockFetch(handle) {
  globalThis.fetch = (input, options) => {
    const url = new URL(input);
    assert.equal(url.hostname, "mock.invalid");
    return Promise.resolve(handle(url, options));
  };
}

beforeEach(() => {
  storage.clear();
  setSession(session(ownerId));
  mockFetch(() => assert.fail("Unexpected network request"));
});

function mountDirections(language = () => "en", { onChange, onSelect = () => {} } = {}) {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) {
      const listeners = new Map();
      nodes.set(id, {
        value: "",
        addEventListener: (event, callback) => listeners.set(event, callback),
        emit: event => listeners.get(event)({ preventDefault() {} }),
        focus() {},
        replaceChildren(...options) { this.options = options; },
      });
    }
    return nodes.get(id);
  };
  const form = get("form");
  form.elements = [get("name"), get("keywords"), get("save"), get("cancel")];
  form.reset = () => { get("name").value = get("keywords").value = ""; };
  const scope = { querySelector: id => get(id.slice("#direction-".length)), querySelectorAll: () => [] };
  const ui = createResearchDirections({ root: scope, results: scope, language, onChange, onSelect, onRetry() {}, onSignIn() {} });
  ui.setOwner({ id: ownerId });
  const selectDirection = id => {
    get("select").value = id;
    get("select").emit("change");
  };
  return { ui, get, selectDirection };
}

test("shared direction selection follows sidebar availability and reports committed snapshots", async () => {
  const second = { ...opened, id: "00000000-0000-4000-8000-000000000004", name: "Second direction", keywords: ["second"] };
  mockFetch(() => Response.json([opened, second]));
  const snapshots = [];
  const reloads = [];
  const { ui, get, selectDirection } = mountDirections(undefined, {
    onChange: snapshot => snapshots.push(snapshot),
    onSelect: () => reloads.push(snapshots.at(-1).selectedId),
  });
  const empty = { directions: [], selectedId: null, canSelect: false, signedIn: false, loading: false, ownerId: null, listStatus: "idle" };
  assert.deepEqual(snapshots[0], empty);
  assert.deepEqual(snapshots.at(-1), { ...empty, signedIn: true, loading: true, ownerId, listStatus: "loading" });
  assert.equal(ui.selectDirection(opened.id), false);
  await setImmediate();
  const ready = ui.getSnapshot();
  assert.deepEqual(ready, snapshots.at(-1));
  assert.deepEqual(ready.directions[0], {
    id: opened.id, name: opened.name, keywords: opened.keywords, updated_at: opened.updated_at,
  });
  ready.directions[0].keywords[0] = "local mutation";
  assert.equal(ui.getSnapshot().directions[0].keywords[0], "original");

  assert.equal(ui.selectDirection(opened.id), true);
  assert.equal(get("select").value, opened.id);
  assert.equal(ui.keywordFor({ title: "The Original paper" }), "original");
  assert.equal(ui.selectDirection(opened.id), true);
  assert.equal(ui.selectDirection("stale-id"), false);
  selectDirection("stale-id");
  assert.equal(get("select").value, opened.id);
  assert.deepEqual(reloads, [opened.id]);

  get("edit").emit("click");
  get("name").value = "Private draft";
  assert.equal(snapshots.at(-1).canSelect, false);
  assert.equal(snapshots.at(-1).directions[0].name, opened.name);
  assert.equal(ui.selectDirection(second.id), false);
  assert.equal(ui.selectDirection(null), false);
  assert.equal(get("name").value, "Private draft");
  get("cancel").emit("click");
  assert.equal(snapshots.at(-1).canSelect, true);

  selectDirection(second.id);
  assert.equal(ui.getSnapshot().selectedId, second.id);
  assert.equal(ui.selectDirection(""), true);
  assert.equal(get("select").value, "");
  assert.equal(ui.selectDirection(opened.id), true);
  ui.setOwner(null);
  assert.deepEqual(snapshots.at(-1), empty);
  assert.deepEqual(reloads, [opened.id, second.id, null, opened.id, null]);
  assert.equal(ui.selectDirection(opened.id), false);
});

test("update compares the exact revision and exposes a conflict for zero affected rows", async () => {
  const abort = new AbortController();
  const values = { name: "Draft name", keywords: ["draft"] };
  mockFetch((url, options) => {
    assert.equal(url.searchParams.get("id"), `eq.${opened.id}`);
    assert.equal(url.searchParams.get("user_id"), `eq.${ownerId}`);
    assert.equal(url.searchParams.get("updated_at"), `eq.${opened.updated_at}`);
    assert.equal(options.method, "PATCH");
    assert.equal(options.signal, abort.signal);
    assert.equal(options.headers.Authorization, "Bearer access-start");
    assert.deepEqual(JSON.parse(options.body), values);
    return Response.json([]);
  });
  await assert.rejects(updateResearchDirection(ownerId, opened.id, values), { code: "INVALID_DIRECTION_VERSION" });
  await assert.rejects(updateResearchDirection(ownerId, opened.id, values, {
    expectedUpdatedAt: opened.updated_at,
    signal: abort.signal,
  }), { status: 409, code: "DIRECTION_CONFLICT" });
});

test("conflict preserves the draft, blocks save until refresh, and publishes only an explicit retry", async () => {
  let serverRow = opened;
  let failNextList = false;
  const expectedVersions = [];
  mockFetch((url, options) => {
    if (options.method === "GET") {
      if (failNextList) {
        failNextList = false;
        return Response.json({}, { status: 503 });
      }
      return Response.json([serverRow]);
    }
    const expected = url.searchParams.get("updated_at");
    expectedVersions.push(expected);
    if (expected !== `eq.${serverRow.updated_at}`) return Response.json([]);
    serverRow = { ...serverRow, ...JSON.parse(options.body), updated_at: "2026-12-12T00:00:02+00:00" };
    return Response.json([serverRow]);
  });
  let language = "en";
  const { ui, get, selectDirection } = mountDirections(() => language);
  await setImmediate();
  selectDirection(opened.id);
  get("edit").emit("click");
  get("name").value = "My draft";
  get("keywords").value = "my keyword";
  serverRow = latest;
  failNextList = true;

  get("form").emit("submit");
  await setImmediate();
  assert.equal(get("name").value, "My draft");
  assert.equal(get("keywords").value, "my keyword");
  assert.equal(get("save").disabled, true);
  assert.equal(get("list-retry").hidden, false);
  assert.match(get("notice").textContent, /Could not refresh/);
  await get("list-retry").emit("click");
  assert.deepEqual(expectedVersions, [`eq.${opened.updated_at}`]);
  assert.equal(get("save").textContent, "Replace with my draft");
  assert.match(get("notice").textContent, /Name from other tab.*remote/);
  assert.equal(get("name").value, "My draft");
  assert.equal(get("keywords").value, "my keyword");
  language = "zh";
  ui.redraw();
  assert.equal(get("save").textContent, "用我的草稿替换");

  get("form").emit("submit");
  await setImmediate();
  assert.deepEqual(expectedVersions, [`eq.${opened.updated_at}`, `eq.${latest.updated_at}`]);
  assert.equal(serverRow.name, "My draft");
  assert.deepEqual(serverRow.keywords, ["my keyword"]);
  assert.equal(get("form").hidden, true);
});

for (const method of ["PATCH", "DELETE"]) {
  test(`${method} reconciles the selection if another tab deleted the direction`, async () => {
    let list = [opened];
    mockFetch((_, options) => {
      if (options.method === "GET") return Response.json(list);
      assert.equal(options.method, method);
      return Response.json([]);
    });
    const { ui, get, selectDirection } = mountDirections();
    await setImmediate();
    selectDirection(opened.id);
    list = [];
    if (method === "PATCH") {
      get("edit").emit("click");
      get("form").emit("submit");
    } else {
      get("delete").emit("click");
    }
    assert.equal(ui.getSnapshot().canSelect, false);
    assert.equal(ui.selectDirection(null), false);
    await setImmediate();
    assert.equal(ui.hasSelection(), false);
    assert.equal(get("form").hidden, true);
    assert.deepEqual(get("select").options.map(option => option.value), [""]);
    assert.match(get("notice").textContent, /already been deleted/);
  });
}

test("an account change aborts reconciliation and drops the old draft", async () => {
  let completeOldList;
  let oldSignal;
  let conflict = false;
  mockFetch((url, options) => {
    if (options.method === "PATCH") {
      conflict = true;
      return Response.json([]);
    }
    if (url.searchParams.get("user_id") === `eq.${otherOwnerId}`) return Response.json([]);
    if (!conflict) return Response.json([opened]);
    oldSignal = options.signal;
    return new Promise(resolve => { completeOldList = resolve; });
  });
  const { ui, get, selectDirection } = mountDirections();
  await setImmediate();
  selectDirection(opened.id);
  get("edit").emit("click");
  get("name").value = "Old private draft";
  get("form").emit("submit");
  await setImmediate();
  setSession(session(otherOwnerId, "new-owner"));
  ui.setOwner({ id: otherOwnerId });
  assert.equal(oldSignal.aborted, true);
  completeOldList(Response.json([latest]));
  await setImmediate();
  assert.equal(get("name").value, "");
  assert.equal(get("form").hidden, true);
  assert.deepEqual(get("select").options.map(option => option.value), [""]);
  assert.deepEqual(ui.getSnapshot().directions, []);
  assert.doesNotMatch(get("notice").textContent, /Old private draft|Name from other tab/);
});

test("a second JWT rejection signs out only if the rejected token is still current", async () => {
  const rejection = () => Response.json({ code: "PGRST301" }, { status: 401 });
  const observed = [];
  const unsubscribe = onAuthStateChange(user => observed.push(user?.id ?? null));
  try {
    let privateRequests = 0;
    mockFetch((url, options) => {
      if (url.searchParams.get("grant_type") === "refresh_token") return Response.json(session(ownerId, "refreshed"));
      privateRequests++;
      assert.equal(options.headers.Authorization, privateRequests === 1 ? "Bearer access-start" : "Bearer access-refreshed");
      return rejection();
    });
    await assert.rejects(listResearchDirections(ownerId), { status: 401, code: "AUTH_REQUIRED" });
    assert.equal(privateRequests, 2);
    assert.equal(storage.has(sessionKey), false);
    assert.equal(observed.at(-1), null);

    setSession(session(ownerId));
    mockFetch((url, options) => {
      if (url.searchParams.get("grant_type") === "refresh_token") return Response.json(session(ownerId, "refreshed"));
      if (options.headers.Authorization === "Bearer access-refreshed") setSession(session(ownerId, "newer"));
      return rejection();
    });
    await assert.rejects(listResearchDirections(ownerId), { status: 401, code: "PGRST301" });
    assert.equal(JSON.parse(storage.get(sessionKey)).access_token, "access-newer");
  } finally {
    unsubscribe();
  }
});
