import { SUPABASE_URL } from "./config.js?v=20261212b";
import { requestSupabaseRows } from "./research-directions-api.js?v=20261212g";

const REVALIDATE_AFTER = 5 * 60_000;
const REVALIDATE_PENDING_AFTER = 25_000;
const REQUEST_TIMEOUT = 12_000;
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
  const freshClassified = data.fresh_classified ?? classified;
  const ids = new Set(data.paper_ids);
  const preliminaryIds = data.preliminary_ids ?? [];
  if (!Array.isArray(preliminaryIds) || preliminaryIds.some(id => !ids.has(id))) return null;
  const preliminary = new Set(preliminaryIds);
  if (![total, classified, freshClassified, corpus_total, recent7, recent30].every(isCount)
      || ids.size !== data.paper_ids.length || total !== ids.size
      || total > classified || freshClassified > classified || classified > corpus_total
      || recent7 > recent30 || recent30 > total
      || (data.refreshing !== undefined && (!isCount(data.refreshing) || data.refreshing > classified))
      || typeof window_complete !== "boolean" || typeof today_date !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(today_date)
      || (today_count !== null && (!isCount(today_count) || today_count > total))
      || (today_total != null && (!isCount(today_total) || today_count > today_total))
      || [...ids].some(id => canonicalArxivId(id) !== id || id === null)
      || data.years.some(row => !Number.isInteger(row?.year) || !isCount(row.count))) return null;
  return {
    status: freshClassified === corpus_total && window_complete ? "ready" : "partial",
    data,
    isPreliminary(paper) {
      const urlId = canonicalArxivId(paper?.arxiv_url);
      return preliminary.has(ids.has(urlId) ? urlId : canonicalArxivId(typeof paper === "string" ? paper : paper?.id));
    },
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

function canKeepLastResult(error) {
  return error?.code === "NETWORK_ERROR" || error?.name === "TimeoutError" ||
    error?.status === 408 || error?.status === 429 || error?.status >= 500;
}

export function createResearchMemberships({ onChange } = {}) {
  let ownerId = null;
  let revisions = new Map();
  let entries = new Map();
  let request;
  let checkedAt = 0;

  function revalidate({ force = false, full = false } = {}) {
    if (request && (!full || request.full)) return request.promise;
    if (full) request?.controller.abort();
    const allReady = [...entries.values()].every(entry => entry.status === "ready");
    const maxAge = allReady ? REVALIDATE_AFTER : REVALIDATE_PENDING_AFTER;
    if (!ownerId || !revisions.size || (!full && !force && Date.now() - checkedAt < maxAge)) {
      return Promise.resolve();
    }
    const controller = new AbortController();
    const transport = new AbortController();
    const signal = transport.signal;
    controller.signal.addEventListener("abort", () => transport.abort(), { once: true });
    const timeout = () => transport.abort(new DOMException("Deadline reached", "TimeoutError"));
    const timer = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT) : null;
    timer?.addEventListener("abort", timeout, { once: true });
    const fallbackTimer = timer ? null : setTimeout(timeout, REQUEST_TIMEOUT);
    const pending = { controller, full };
    let failed = false;
    const changed = new Set();
    const store = (id, entry) => {
      const previous = entries.get(id);
      if (previous?.status === entry.status && previous.generatedAt === entry.generatedAt
          && (!full || JSON.stringify(previous.data) === JSON.stringify(entry.data))) return;
      changed.add(id);
      entries.set(id, entry);
    };
    request = pending;
    const ids = [...revisions.keys()];
    const expectedOwner = ownerId;
    const current = () => request === pending && !controller.signal.aborted;
    const includePayload = `${MEMBERSHIP_FIELDS},payload`;
    const absent = new Set();
    let onAbort;
    const abort = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    async function refresh() {
      const initial = full || !checkedAt;
      const heads = await listMemberships(expectedOwner, ids, signal, initial ? includePayload : MEMBERSHIP_FIELDS);
      if (!current() || signal.aborted) return;
      const byId = new Map(heads.map(row => [row?.direction_id, row]));
      const changedIds = [];
      for (const id of ids) {
        const row = byId.get(id);
        if (!row || revisions.get(id) !== row.direction_updated_at) {
          absent.add(id);
          store(id, empty("pending"));
          continue;
        }
        if (!full && row.generated_at === entries.get(id)?.generatedAt && entries.get(id)?.data) continue;
        changedIds.push(id);
      }
      if (!changedIds.length) return;
      const rows = initial ? heads : await listMemberships(expectedOwner, changedIds, signal, includePayload);
      if (!current() || signal.aborted) return;
      const payloads = initial ? byId : new Map(rows.map(row => [row?.direction_id, row]));
      for (const id of changedIds) {
        const row = payloads.get(id);
        if (row && row.direction_updated_at !== revisions.get(id)) {
          store(id, empty("pending"));
          continue;
        }
        const membership = parsePayload(row?.payload);
        if (membership) store(id, { ...membership, generatedAt: row.generated_at });
        else {
          failed = true;
          if (!entries.get(id)?.data) store(id, empty("error"));
        }
      }
    }
    pending.promise = Promise.race([refresh(), abort]).catch(error => {
      if (!current()) return;
      failed = true;
      for (const id of ids) {
        if (canKeepLastResult(error) && (entries.get(id)?.data || absent.has(id))) continue;
        store(id, empty("error"));
      }
    }).finally(() => {
      timer?.removeEventListener("abort", timeout);
      clearTimeout(fallbackTimer);
      signal.removeEventListener("abort", onAbort);
      if (request !== pending) return;
      checkedAt = Date.now();
      request = undefined;
      if (changed.size) return onChange?.(changed);
    }).then(() => {
      if (controller.signal.aborted) return;
      return { failed, changed };
    }).catch(() => {
      console.warn("Could not render AI research matches.");
      return { failed: true, changed };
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
