import { SUPABASE_URL } from "./config.js?v=20261212b";
import { requestSupabaseRows } from "./research-directions-api.js?v=20261212e";

const REVALIDATE_AFTER = 5 * 60_000;
const REVALIDATE_PENDING_AFTER = 25_000;
const PAGE_SIZE = 40;
const MEMBERSHIP_FIELDS = "direction_id,direction_updated_at,generated_at";
const DIRECTION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?$/i;
const ARXIV_URL = /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\//i;
const isCount = value => Number.isSafeInteger(value) && value >= 0;

export function canonicalArxivId(id) {
  if (typeof id !== "string") return null;
  const bare = id.trim()
    .replace(/^arxiv:\s*/i, "")
    .replace(ARXIV_URL, "")
    .replace(/\.pdf$/i, "");
  return bare.match(ARXIV_ID)?.[1].toLowerCase() ?? null;
}

function parsePayload(data) {
  if (!data || !Array.isArray(data.paper_ids) || !Array.isArray(data.years)) return null;
  const { total, classified, corpus_total, window_complete, today_date, today_count, today_total, recent7, recent30 } = data;
  const ids = new Set(data.paper_ids);
  if (![total, classified, corpus_total, recent7, recent30].every(isCount)
      || ids.size !== data.paper_ids.length || total !== ids.size
      || total > classified || classified > corpus_total || recent7 > recent30 || recent30 > total
      || typeof window_complete !== "boolean" || typeof today_date !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(today_date)
      || (today_count !== null && (!isCount(today_count) || today_count > total))
      || (today_total != null && (!isCount(today_total) || today_count > today_total))
      || [...ids].some(id => canonicalArxivId(id) !== id || id === null)
      || data.years.some(row => !Number.isInteger(row?.year) || !isCount(row.count))) return null;
  return {
    status: classified === corpus_total && window_complete ? "ready" : "partial",
    data,
    matches(paper) {
      const id = typeof paper === "string" ? paper : paper?.id;
      if (ids.has(canonicalArxivId(paper?.arxiv_url))) return true;
      if (paper?._isCurated && !(/^arxiv:\s*/i.test(id) || ARXIV_URL.test(id))) return false;
      return ids.has(canonicalArxivId(id));
    },
  };
}

async function listMemberships(ownerId, ids, signal, fields) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/research_direction_memberships`);
  url.searchParams.set("select", fields);
  const rows = [];
  for (let offset = 0; offset < ids.length; offset += PAGE_SIZE) {
    url.searchParams.set("direction_id", `in.(${ids.slice(offset, offset + PAGE_SIZE).join(",")})`);
    rows.push(...await requestSupabaseRows(url, { ownerId, signal }));
  }
  return rows;
}

const emptyMatch = () => false;
const empty = status => ({ status, data: null, generatedAt: null, matches: emptyMatch });

export function createResearchMemberships({ onChange } = {}) {
  let ownerId = null;
  let revisions = new Map();
  let entries = new Map();
  let request;
  let checkedAt = 0;

  function revalidate({ force = false } = {}) {
    if (request) return request.promise;
    const allReady = [...entries.values()].every(entry => entry.status === "ready");
    const maxAge = allReady ? REVALIDATE_AFTER : REVALIDATE_PENDING_AFTER;
    if (!ownerId || !revisions.size || (!force && Date.now() - checkedAt < maxAge)) {
      return Promise.resolve();
    }
    const controller = new AbortController();
    const { signal } = controller;
    const pending = { controller };
    const changed = new Set();
    const store = (id, entry) => {
      const previous = entries.get(id);
      if (previous?.status === entry.status && previous.generatedAt === entry.generatedAt) return;
      changed.add(id);
      entries.set(id, entry);
    };
    request = pending;
    const ids = [...revisions.keys()];
    const expectedOwner = ownerId;
    const current = () => request === pending && !signal.aborted;
    const includePayload = `${MEMBERSHIP_FIELDS},payload`;
    pending.promise = (async () => {
      if (!checkedAt) return listMemberships(expectedOwner, ids, signal, includePayload);
      const heads = await listMemberships(expectedOwner, ids, signal, MEMBERSHIP_FIELDS);
      if (!current()) return [];
      const missing = heads.filter(row => row?.direction_updated_at === revisions.get(row?.direction_id) &&
        entries.get(row.direction_id)?.generatedAt !== row.generated_at).map(row => row.direction_id);
      if (!missing.length) return heads;
      const changedIds = new Set(missing);
      const updated = await listMemberships(expectedOwner, missing, signal, includePayload);
      return [...heads.filter(row => !changedIds.has(row.direction_id)), ...updated];
    })().then(rows => {
      if (request !== pending || signal.aborted) return;
      const byId = new Map(rows.map(row => [row?.direction_id, row]));
      for (const [id, revision] of revisions) {
        const row = byId.get(id);
        if (!row || revision !== row.direction_updated_at) {
          store(id, empty("pending"));
          continue;
        }
        if (row.generated_at === entries.get(id)?.generatedAt && entries.get(id)?.data) continue;
        const membership = parsePayload(row.payload);
        store(id, membership ? { ...membership, generatedAt: row.generated_at } : empty("error"));
      }
    }).catch(error => {
      if (request !== pending || signal.aborted) return;
      for (const id of revisions.keys()) {
        if (error?.code === "NETWORK_ERROR" && entries.get(id)?.data) continue;
        store(id, empty("error"));
      }
    }).finally(() => {
      if (request !== pending) return;
      checkedAt = Date.now();
      request = undefined;
      if (changed.size) return onChange?.(changed);
    }).catch(() => {
      console.warn("Could not render AI research matches.");
    });
    return pending.promise;
  }

  function setDirections(snapshot) {
    const nextOwner = snapshot?.ownerId || null;
    const next = new Map(nextOwner ? (snapshot.directions || [])
      .filter(row => row?.semantic_enabled === true && DIRECTION_ID.test(row.id) && typeof row.updated_at === "string")
      .map(({ id, updated_at }) => [id, updated_at]) : []);
    const sameOwner = ownerId === nextOwner;
    if (sameOwner && next.size === revisions.size && [...next].every(([id, time]) => revisions.get(id) === time)) return;

    request?.controller.abort();
    request = undefined;
    entries = new Map([...next].map(([id, time]) => [
      id, (sameOwner && revisions.get(id) === time && entries.get(id)) || empty("loading"),
    ]));
    ownerId = nextOwner;
    revisions = next;
    checkedAt = 0;
    void revalidate({ force: true });
  }

  return {
    setDirections,
    revalidate,
    get(id) { return entries.get(id) ?? null; },
  };
}
