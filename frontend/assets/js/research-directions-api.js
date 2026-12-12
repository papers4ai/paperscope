import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js?v=20261212b";
import {
  clearRejectedUserSession, getCurrentUserAccessToken, readSupabaseError, requireCurrentUser, supabaseError,
} from "./supabase.js?v=20261212b";

const TABLE = "user_research_directions";
const FIELDS = "id,user_id,name,keywords,semantic_enabled,logo,created_at,updated_at";

export async function requestSupabaseRows(url, { ownerId, method = "GET", values, signal } = {}) {
  signal?.throwIfAborted();
  const assertOwner = () => { if (ownerId) requireCurrentUser(ownerId); };
  assertOwner();
  const headers = { apikey: SUPABASE_ANON_KEY };
  if (method !== "GET") headers.Prefer = "return=representation";
  if (values) headers["Content-Type"] = "application/json";
  const body = values ? JSON.stringify(values) : undefined;

  const send = async rejectedToken => {
    let token = SUPABASE_ANON_KEY;
    if (ownerId) {
      await getCurrentUserAccessToken(ownerId, rejectedToken);
      token = requireCurrentUser(ownerId).access_token;
    }
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, {
        method,
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body,
        signal,
        cache: "no-store",
      });
      return { response, token };
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") throw error;
      assertOwner();
      throw supabaseError(0, "NETWORK_ERROR", "Could not reach Supabase.");
    }
  };

  let { response, token } = await send();
  if (ownerId && response.status === 401) ({ response, token } = await send(token));
  signal?.throwIfAborted();
  assertOwner();
  if (!response.ok) {
    const error = await readSupabaseError(response);
    signal?.throwIfAborted();
    assertOwner();
    if (ownerId && error.status === 401 && error.code === "PGRST301") clearRejectedUserSession(ownerId, token);
    throw error;
  }

  const rows = await response.json().catch(error => {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return null;
  });
  signal?.throwIfAborted();
  assertOwner();
  if (!Array.isArray(rows)) {
    throw supabaseError(502, "INVALID_RESPONSE", "Unexpected response from Supabase.");
  }
  return rows;
}

async function requestDirections(ownerId, { method = "GET", id, values, signal, expectedUpdatedAt } = {}) {
  requireCurrentUser(ownerId);
  const url = new URL(`${SUPABASE_URL}/rest/v1/${TABLE}`);
  url.searchParams.set("select", FIELDS);
  if (method !== "POST") url.searchParams.set("user_id", `eq.${ownerId}`);
  if (id !== undefined) url.searchParams.set("id", `eq.${id}`);
  if (expectedUpdatedAt !== undefined) url.searchParams.set("updated_at", `eq.${expectedUpdatedAt}`);
  if (method === "GET") url.searchParams.set("order", "created_at.desc,id.desc");

  const fields = values ? {
    name: values.name, keywords: values.keywords, semantic_enabled: values.semantic_enabled, logo: values.logo,
  } : undefined;
  const rows = await requestSupabaseRows(url, { ownerId, method, values: fields, signal });
  if (rows.some(row => row?.user_id !== ownerId)) {
    throw supabaseError(502, "INVALID_RESPONSE", "Unexpected response from Supabase.");
  }
  return rows;
}

function changedDirection(rows, id) {
  if (rows.length === 1 && rows[0].id && (id === undefined || rows[0].id === id)) return rows[0];
  if (!rows.length && id !== undefined) {
    throw supabaseError(404, "DIRECTION_NOT_FOUND", "This research direction is no longer available.");
  }
  throw supabaseError(502, "INVALID_RESPONSE", "Unexpected response from Supabase.");
}

export function listResearchDirections(ownerId, { signal } = {}) {
  return requestDirections(ownerId, { signal });
}

export async function createResearchDirection(ownerId, values, { signal } = {}) {
  const rows = await requestDirections(ownerId, { method: "POST", values, signal });
  return changedDirection(rows);
}

export async function updateResearchDirection(ownerId, id, values, { signal, expectedUpdatedAt } = {}) {
  if (!id) throw supabaseError(400, "INVALID_DIRECTION_ID", "A research direction ID is required.");
  if (typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt) {
    throw supabaseError(400, "INVALID_DIRECTION_VERSION", "A research direction version is required.");
  }
  const rows = await requestDirections(ownerId, { method: "PATCH", id, values, signal, expectedUpdatedAt });
  if (!rows.length) throw supabaseError(409, "DIRECTION_CONFLICT", "This research direction changed since editing began.");
  return changedDirection(rows, id);
}

export async function deleteResearchDirection(ownerId, id, { signal } = {}) {
  if (!id) throw supabaseError(400, "INVALID_DIRECTION_ID", "A research direction ID is required.");
  const rows = await requestDirections(ownerId, { method: "DELETE", id, signal });
  changedDirection(rows, id);
}
