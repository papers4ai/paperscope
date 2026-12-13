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
const { listResearchDirections, updateResearchDirection } = await import("../frontend/assets/js/research-directions-api.js?v=20261212g");
const { createResearchDirections } = await import("../frontend/assets/js/research-directions.js?v=20261212g");
const { createResearchMemberships } = await import("../frontend/assets/js/research-memberships.js?v=20261212j");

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
  const document = { createElement: createNode, createElementNS: (_, name) => createNode(name) };
  function createNode() {
    const listeners = new Map();
    return {
      ownerDocument: document, value: "", attributes: new Map(), options: [],
      addEventListener: (event, callback) => listeners.set(event, callback),
      emit: event => listeners.get(event)({ preventDefault() {} }),
      focus() {},
      setAttribute(name, value) { this.attributes.set(name, value); },
      append(...children) { this.options.push(...children); },
      replaceChildren(...options) { this.options = options; },
    };
  }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, createNode());
    return nodes.get(id);
  };
  const form = get("form");
  form.elements = [get("name"), get("keywords"), get("semantic"), get("save"), get("cancel")];
  form.reset = () => {
    get("name").value = get("keywords").value = "";
    get("semantic").checked = true;
  };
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
    semantic_enabled: false, logo: "compass",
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

test("only existing keyword directions require words and new directions start with semantic matching enabled", async () => {
  let requestBody;
  mockFetch((url, options) => {
    assert.match(url.searchParams.get("select"), /semantic_enabled/);
    if (options.method === "GET") return Response.json([opened]);
    requestBody = JSON.parse(options.body);
    return Response.json([{ ...opened, id: "semantic-direction", ...requestBody }]);
  });
  const { ui, get, selectDirection } = mountDirections();
  await setImmediate();
  selectDirection(opened.id);
  get("edit").emit("click");
  assert.equal(get("semantic").checked, false);
  assert.equal(get("keywords").required, true);
  get("keywords").value = "";
  get("form").emit("submit");
  assert.match(get("notice").textContent, /1–20 keywords/);
  assert.equal(requestBody, undefined);
  get("cancel").emit("click");

  get("add").emit("click");
  assert.equal(get("semantic").checked, true);
  assert.equal(get("keywords").required, false);
  assert.match(get("keyword-hint").textContent, /Optional hints/);
  get("name").value = "Medical imaging";
  get("form").emit("submit");
  await setImmediate();
  assert.deepEqual(requestBody, { name: "Medical imaging", keywords: [], semantic_enabled: true, logo: "compass" });
  assert.equal(ui.getSnapshot().directions.find(row => row.id === "semantic-direction").semantic_enabled, true);
  assert.equal(ui.keywordFor({ title: "Medical imaging" }), null);

  ui.reportResults({ status: "pending", count: null, semantic: true, curated: true });
  assert.match(get("result-text").textContent, /Waiting for AI matching.*matched arXiv IDs/);
  assert.equal(get("retry").hidden, true);
  ui.reportResults({ status: "error", count: null, semantic: true });
  assert.equal(get("retry").hidden, false);
});

test("picking a card icon saves it without changing paper membership or resubmitting an unchanged icon", async () => {
  const bodies = [];
  let row = { ...opened, semantic_enabled: true, logo: "compass" };
  mockFetch((_, options) => {
    if (options.method === "PATCH") {
      const body = JSON.parse(options.body);
      bodies.push(body);
      row = { ...row, ...body };
    }
    return Response.json([row]);
  });
  let reloads = 0;
  const { ui, get, selectDirection } = mountDirections(undefined, { onSelect: () => reloads++ });
  await setImmediate();
  selectDirection(opened.id);
  get("edit").emit("click");
  const choices = get("logo-picker").options;
  assert.equal(choices.length, 16);
  const heartbeat = choices.find(button => button.attributes.get("aria-label") === "Heartbeat");
  assert.equal(heartbeat.attributes.get("aria-pressed"), "false");
  heartbeat.emit("click");
  assert.equal(heartbeat.attributes.get("aria-pressed"), "true");
  get("form").emit("submit");
  await setImmediate();
  assert.equal(bodies[0].logo, "heart-pulse");
  assert.equal(ui.getSnapshot().directions[0].logo, "heart-pulse");
  assert.equal(ui.getSnapshot().directions[0].updated_at, opened.updated_at);
  assert.equal(reloads, 1);

  get("edit").emit("click");
  assert.equal(heartbeat.attributes.get("aria-pressed"), "true");
  get("form").emit("submit");
  await setImmediate();
  assert.equal(Object.hasOwn(bodies[1], "logo"), false);
});

const semantic = { ...opened, semantic_enabled: true };
const matching = {
  direction_id: semantic.id, direction_updated_at: semantic.updated_at, generated_at: "2026-12-12T10:00:00Z",
  payload: {
    paper_ids: ["2612.12345"], total: 1, classified: 2, corpus_total: 2,
    window_complete: true, today_date: "2026-12-12", today_count: 1, today_total: 2,
    recent7: 1, recent30: 1, years: [{ year: 2026, count: 1 }],
  },
};

test("membership requests use current user auth and honor coverage and canonical arXiv IDs", async () => {
  const notifications = [];
  let requests = 0;
  let response = [];
  mockFetch((url, options) => {
    requests++;
    assert.equal(url.pathname, "/rest/v1/research_direction_memberships");
    assert.equal(url.searchParams.get("direction_id"), `in.(${semantic.id})`);
    assert.equal(options.headers.Authorization, "Bearer access-start");
    return response === null ? Response.json({}, { status: 503 }) : Response.json(response);
  });
  const membership = createResearchMemberships({ onChange: () => notifications.push(membership.get(semantic.id)) });
  membership.setDirections({ ownerId, directions: [opened] });
  assert.equal(membership.get(semantic.id), null);
  membership.setDirections({ ownerId, directions: [semantic] });
  assert.equal(membership.get(semantic.id).status, "loading");
  await membership.revalidate();
  assert.equal(membership.get(semantic.id).status, "pending");
  await membership.revalidate();
  assert.equal(requests, 1);

  response = [{ ...matching, generated_at: "2026-12-12T01:00:00.123456+00:00",
    payload: { ...matching.payload, corpus_total: 10, preliminary_ids: ["2612.12345"] } }];
  await membership.revalidate({ force: true });
  const partial = membership.get(semantic.id);
  assert.equal(partial.status, "partial");
  assert.equal(partial.data.today_total, 2);
  assert.equal(partial.isPreliminary("2612.12345v2"), true);
  assert.equal(partial.isPreliminary("2612.88888"), false);
  assert.equal(partial.matches("https://arxiv.org/pdf/2612.12345v3.pdf"), true);
  assert.equal(partial.matches({ id: "2612.12345", _isCurated: true }), false);
  assert.equal(partial.matches({ id: "arXiv:2612.12345v2", _isCurated: true }), true);
  assert.equal(partial.matches({ id: "doi:10.1234/example", _isCurated: true, arxiv_url: "https://arxiv.org/abs/2612.12345" }), true);
  assert.equal(partial.matches({ id: "2612.99999", title: "Original keyword" }), false);
  response = [matching];
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id).status, "ready");
  response = null;
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id).status, "ready");
  assert.deepEqual(notifications.map(row => row.status), ["pending", "partial", "ready"]);
});

test("transient membership payload failures preserve confirmed matches but missing heads clear them", async () => {
  const refreshed = {
    ...matching, generated_at: "2026-12-13T01:00:00.000001+00:00",
    payload: { ...matching.payload, refreshing: 1, fresh_classified: 1 },
  };
  let operation = "initial";
  mockFetch(url => {
    const full = url.searchParams.get("select").includes("payload");
    if (operation === "network") return Promise.reject(new Error("offline"));
    if (!full) return Response.json(operation === "missing-head" ? [] : [refreshed]);
    if (operation === "missing-payload") return Response.json([]);
    if (operation === "bad-payload") return Response.json([{ ...refreshed, payload: null }]);
    if (operation === "payload-503") return Response.json({}, { status: 503 });
    return Response.json([operation === "initial" ? matching : refreshed]);
  });
  const membership = createResearchMemberships();
  membership.setDirections({ ownerId, directions: [semantic] });
  await membership.revalidate();
  const confirmed = membership.get(semantic.id);
  assert.equal(confirmed.status, "ready");
  for (const next of ["network", "payload-503", "missing-payload", "bad-payload"]) {
    operation = next;
    await membership.revalidate({ force: true });
    assert.equal(membership.get(semantic.id), confirmed);
  }
  operation = "refreshed";
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id).status, "partial");
  assert.equal(membership.get(semantic.id).data.refreshing, 1);
  assert.equal(membership.get(semantic.id).matches("2612.12345"), true);
  operation = "missing-head";
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id).status, "pending");
  assert.equal(membership.get(semantic.id).data, null);
});

test("membership requests time out without losing confirmed matches or blocking another retry", async t => {
  const clock = new AbortController();
  let block = false;
  let signal;
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", duration => block ? clock.signal : timeout(duration));
  mockFetch((_, options) => {
    signal = options.signal;
    return block ? new Promise(() => {}) : Response.json([matching]);
  });
  const membership = createResearchMemberships();
  membership.setDirections({ ownerId, directions: [semantic] });
  await membership.revalidate();
  const confirmed = membership.get(semantic.id);
  block = true;
  const blocked = membership.revalidate({ force: true });
  await setImmediate();
  clock.abort(new DOMException("Deadline reached", "TimeoutError"));
  await blocked;
  assert.equal(signal.aborted, true);
  assert.equal(membership.get(semantic.id), confirmed);
  block = false;
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id), confirmed);
});

test("invalid initial membership payloads report an error and auth errors clear confirmed data", async () => {
  let result = Response.json([{ ...matching, payload: null }]);
  mockFetch(() => result);
  const membership = createResearchMemberships();
  membership.setDirections({ ownerId, directions: [semantic] });
  await membership.revalidate();
  assert.equal(membership.get(semantic.id).status, "error");

  mockFetch(() => Response.json([matching]));
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id).status, "ready");
  result = Response.json({}, { status: 403 });
  mockFetch(() => result);
  await membership.revalidate({ force: true });
  assert.equal(membership.get(semantic.id).status, "error");
  assert.equal(membership.get(semantic.id).data, null);
});

test("unchanged classification polls only fetch revision metadata and do not refresh the view", async () => {
  const fields = [];
  const changes = [];
  let row = matching;
  mockFetch(url => {
    const select = url.searchParams.get("select");
    fields.push(select);
    if (select.includes("payload")) return Response.json([row]);
    return Response.json([{
      direction_id: row.direction_id, direction_updated_at: row.direction_updated_at, generated_at: row.generated_at,
    }]);
  });
  const membership = createResearchMemberships({ onChange: ids => changes.push([...ids]) });
  membership.setDirections({ ownerId, directions: [semantic] });
  await membership.revalidate();
  await membership.revalidate({ force: true });
  assert.deepEqual(fields.map(select => select.includes("payload")), [true, false]);
  assert.deepEqual(changes, [[semantic.id]]);
  row = { ...matching, generated_at: "2026-12-13T01:00:00.000001+00:00" };
  await membership.revalidate({ force: true });
  assert.deepEqual(fields.map(select => select.includes("payload")), [true, false, false, true]);
  assert.deepEqual(changes, [[semantic.id], [semantic.id]]);
});

test("membership changes discard responses for earlier revisions and accounts", async () => {
  const inFlight = [];
  mockFetch((_, options) => new Promise(resolve => inFlight.push({ resolve, signal: options.signal })));
  const membership = createResearchMemberships();
  membership.setDirections({ ownerId, directions: [semantic] });
  await setImmediate();
  const revised = { ...semantic, updated_at: latest.updated_at };
  membership.setDirections({ ownerId, directions: [revised] });
  await setImmediate();
  assert.equal(inFlight[0].signal.aborted, true);
  inFlight[0].resolve(Response.json([matching]));
  inFlight[1].resolve(Response.json([matching]));
  await membership.revalidate();
  assert.equal(membership.get(semantic.id).status, "pending");
  const retry = membership.revalidate({ force: true });
  await setImmediate();
  setSession(session(otherOwnerId, "new-owner"));
  membership.setDirections({ ownerId: otherOwnerId, directions: [] });
  assert.equal(inFlight[2].signal.aborted, true);
  inFlight[2].resolve(Response.json([{ ...matching, direction_updated_at: revised.updated_at }]));
  await retry;
  assert.equal(membership.get(semantic.id), null);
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

test("manual refresh reads the full snapshot, reports failures and retries unchanged timestamps", async () => {
  let row = matching;
  mockFetch(url => {
    assert.ok(url.searchParams.get("select").includes("payload"));
    return row ? Response.json([row]) : new Response(null, { status: 503 });
  });
  const membership = createResearchMemberships();
  membership.setDirections({ ownerId, directions: [semantic] });
  await membership.revalidate();
  const before = membership.get(semantic.id);
  row = null;
  assert.equal((await membership.revalidate({ full: true })).failed, true);
  assert.strictEqual(membership.get(semantic.id), before);
  row = { ...matching, payload: { ...matching.payload, preliminary_ids: matching.payload.paper_ids } };
  const update = await membership.revalidate({ full: true });
  assert.equal(update.failed, false);
  assert.ok(update.changed.has(semantic.id));
  assert.equal(membership.get(semantic.id).isPreliminary("2612.12345"), true);
  assert.equal((await membership.revalidate({ full: true })).changed.size, 0);
});
