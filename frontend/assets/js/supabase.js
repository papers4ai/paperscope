// 轻量 Supabase REST 封装 (避免引入完整 SDK，保持前端体积小)。
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js?v=20261212b";

// ==================== Auth ====================

const AUTH_STORAGE_KEY = "paperscope_session";
const AUTH_REFRESH_BUFFER_SECONDS = 30;
const authListeners = new Set();
let authAttempt = 0;
let pendingRefresh = null;

/** 从 localStorage 读取当前 session */
export function getStoredSession() {
  try {
    return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || "null");
  } catch { return null; }
}

/** 持久化 session */
function saveSession(session) {
  if (session) {
    const expiresAt = sessionExpiresAt(session) || Date.now() / 1000 + Number(session.expires_in || 0);
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ ...session, expires_at: expiresAt }));
  } else {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  }
  notifyAuthChange(session?.user ?? null);
}

function notifyAuthChange(user) {
  authListeners.forEach(callback => callback(user));
}

/** 注册 auth 状态变更回调，并立即读取当前用户。 */
export function onAuthStateChange(callback) {
  authListeners.add(callback);
  callback(getStoredSession()?.user ?? null);
  return () => authListeners.delete(callback);
}

window.addEventListener("storage", event => {
  if (event.storageArea !== localStorage || (event.key !== AUTH_STORAGE_KEY && event.key !== null)) return;
  if (event.key === null || sessionUserId(event.oldValue) !== sessionUserId(event.newValue)) authAttempt++;
  notifyAuthChange(getStoredSession()?.user ?? null);
});

function sessionUserId(storedValue) {
  try {
    return JSON.parse(storedValue)?.user?.id;
  } catch {
    return undefined;
  }
}

function sessionExpiresAt(session) {
  if (Number(session.expires_at) > 0) return Number(session.expires_at);
  // 支持旧版本存储的会话。JWT 中的 exp 仅用于决定何时请求续期。
  try {
    const payload = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return Number(JSON.parse(atob(payload)).exp) || 0;
  } catch {
    return 0;
  }
}

export function supabaseError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

export async function readSupabaseError(response) {
  const body = await response.json().catch(() => null);
  return supabaseError(
    response.status,
    body?.code || body?.error_code || `HTTP_${response.status}`,
    body?.message || body?.msg || body?.error_description || `Supabase ${response.status}`,
  );
}

function authRequired() {
  return supabaseError(401, "AUTH_REQUIRED", "Sign in to access your research directions.");
}

function authChanged() {
  return supabaseError(401, "AUTH_CHANGED", "The signed-in account has changed.");
}

export function requireCurrentUser(ownerId) {
  const session = getStoredSession();
  if (!ownerId || !session?.user?.id || !session.access_token) throw authRequired();
  if (session.user.id !== ownerId) throw authChanged();
  return session;
}

export function clearRejectedUserSession(ownerId, rejectedAccessToken) {
  if (requireCurrentUser(ownerId).access_token === rejectedAccessToken) {
    saveSession(null);
    throw authRequired();
  }
}

function needsRefresh(session, rejectedAccessToken) {
  return session.access_token === rejectedAccessToken
    || sessionExpiresAt(session) <= Date.now() / 1000 + AUTH_REFRESH_BUFFER_SECONDS;
}

async function refreshUserSession(ownerId, rejectedAccessToken) {
  const previous = requireCurrentUser(ownerId);
  if (!needsRefresh(previous, rejectedAccessToken)) return;
  if (!previous.refresh_token) {
    saveSession(null);
    throw authRequired();
  }

  let response;
  try {
    response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ refresh_token: previous.refresh_token }),
    });
  } catch {
    requireCurrentUser(ownerId);
    throw supabaseError(0, "NETWORK_ERROR", "Could not refresh the Supabase session.");
  }

  const result = await response.json().catch(() => null);
  const current = requireCurrentUser(ownerId);
  // 登出、换号或其他标签页完成续期后，丢弃旧请求的响应。
  if (current.access_token !== previous.access_token || current.refresh_token !== previous.refresh_token) return;

  if (!response.ok) {
    if ([400, 401, 403].includes(response.status)) {
      saveSession(null);
      throw authRequired();
    }
    throw supabaseError(response.status, "AUTH_REFRESH_FAILED", "Could not refresh the Supabase session.");
  }
  if (!result?.access_token || !result.refresh_token || result.user?.id !== ownerId) {
    saveSession(null);
    throw authRequired();
  }
  saveSession(result);
}

export async function getCurrentUserAccessToken(ownerId, rejectedAccessToken = null) {
  let session = requireCurrentUser(ownerId);
  if (!needsRefresh(session, rejectedAccessToken)) return session.access_token;

  if (pendingRefresh?.ownerId === ownerId && pendingRefresh.refreshToken === session.refresh_token) {
    await pendingRefresh.promise;
  } else {
    // Web Locks 可在同源标签页之间协调 refresh token 的轮换。
    const refresh = () => refreshUserSession(ownerId, rejectedAccessToken);
    const promise = navigator.locks
      ? navigator.locks.request(AUTH_STORAGE_KEY, refresh)
      : refresh();
    pendingRefresh = { ownerId, refreshToken: session.refresh_token, promise };
    try {
      await promise;
    } finally {
      if (pendingRefresh?.promise === promise) pendingRefresh = null;
    }
  }
  session = requireCurrentUser(ownerId);
  if (session.access_token === rejectedAccessToken) throw authRequired();
  return session.access_token;
}

/**
 * 邮箱 + 密码登录
 * @returns {user, access_token, ...}
 */
export async function signInWithEmail(email, password) {
  const attempt = ++authAttempt;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
    },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error_description || data.msg || "登录失败");
  if (attempt !== authAttempt) throw authChanged();
  saveSession(data);
  return data;
}

/**
 * 邮箱注册
 */
export async function signUpWithEmail(email, password) {
  const attempt = ++authAttempt;
  // emailRedirectTo 通过 X-Redirect-To Header 传递（GoTrue REST API 规范）
  // 自动取当前页面 URL，本地 / 线上都能正确回跳
  const emailRedirectTo = window.location.origin + window.location.pathname;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
      "X-Redirect-To": emailRedirectTo,
    },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error_description || data.msg || "注册失败");
  if (attempt !== authAttempt) throw authChanged();
  if (data.access_token) saveSession(data);
  return data;
}

/**
 * GitHub OAuth —— 跳转到 Supabase 授权页面
 * 授权成功后 GitHub 会回调到 redirect_to，带上 #access_token=...
 */
export function signInWithGitHub() {
  const redirectTo = encodeURIComponent(window.location.origin + window.location.pathname);
  window.location.href = `${SUPABASE_URL}/auth/v1/authorize?provider=github&redirect_to=${redirectTo}`;
}

/**
 * 登出
 */
export async function signOut() {
  const sess = getStoredSession();
  authAttempt++;
  saveSession(null);
  if (sess?.access_token) {
    await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${sess.access_token}`,
      },
    }).catch(() => {});
  }
}

/**
 * 处理 OAuth 回调：页面 URL hash 里含 access_token 时调用
 * 返回解析到的 session 或 null
 */
export function handleOAuthCallback() {
  // Supabase 有时用 hash（#access_token=...），有时用 query（?access_token=...）
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const params = hash.has("access_token") ? hash : new URLSearchParams(window.location.search);
  const accessToken = params.get("access_token");
  if (!accessToken) return null;

  // 构造 session 对象
  const session = {
    access_token:  accessToken,
    refresh_token: params.get("refresh_token") || "",
    token_type:    params.get("token_type") || "bearer",
    expires_in:    Number(params.get("expires_in") || 3600),
    expires_at:    Number(params.get("expires_at")),
    user: null,
  };
  const attempt = ++authAttempt;
  saveSession(null);
  // 清掉 URL hash / query，避免刷新后重复处理。
  history.replaceState(null, "", window.location.pathname);

  // 用 access_token 拉取用户信息（hash 里不含 user 字段）
  fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}` },
  })
    .then(r => r.ok ? r.json() : null)
    .then(user => {
      if (attempt === authAttempt && user?.id) {
        session.user = user;
        saveSession(session);
      }
    })
    .catch(() => {});
  return session;
}

// ==================== REST helpers ====================

async function restGet(path, params = {}) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
  });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${await r.text()}`);
  return r.json();
}

// 仅取行数，不拉数据。利用 PostgREST 的 Content-Range header
async function restCount(path, params = {}) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  url.searchParams.set("select", "id");
  url.searchParams.set("limit", "1");
  const r = await fetch(url, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      Prefer: "count=exact",
    },
  });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${await r.text()}`);
  const cr = r.headers.get("Content-Range") || "0-0/0";
  return parseInt(cr.split("/")[1], 10) || 0;
}

export async function listPapers({
  mode = "feed", domain = "all", source = [], year = "",
  paperType = [], sortBy = "published_at", limit = 50, offset = 0, search = "",
  tier = "", venue = "", hasCode = false, task = "",
} = {}) {
  const params = {
    select: "*",
    order: `${sortBy}.desc.nullslast`,
    limit: String(limit),
    offset: String(offset),
  };
  if (mode === "feed") params.source = "eq.arxiv";
  else if (mode === "curated") params.source = "in.(s2,pubmed)";

  if (source.length) params.source = `in.(${source.join(",")})`;
  if (domain !== "all") params.domains = `cs.{${domain}}`;
  if (year) params.year = `eq.${year}`;
  if (paperType.length) params.paper_type = `in.(${paperType.join(",")})`;
  if (search) params.title = `ilike.*${search}*`;
  if (tier)  params.venue_tier = `eq.${tier}`;
  if (venue) params.venue = `eq.${venue}`;
  if (hasCode) params.code_links = "neq.{}";
  if (task) params.tasks = `cs.{${task}}`;

  return restGet("papers", params);
}

// 速览仪表盘：4 张统计卡 + 年份×领域 趋势
export async function fetchDashboardStats() {
  const baseFeed = { source: "eq.arxiv" };
  const domains = ["world_model", "physical_ai", "medical_ai"];
  const years = [2023, 2024, 2025, 2026];

  const totalP = restCount("papers", baseFeed);
  const domainCountsP = Promise.all(
    domains.map(d => restCount("papers", { ...baseFeed, domains: `cs.{${d}}` }))
  );
  const recentP = restCount("papers", {
    ...baseFeed,
    published_at: `gte.${new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)}`,
  });
  const recentDomainP = Promise.all(
    domains.map(d => restCount("papers", {
      ...baseFeed,
      domains: `cs.{${d}}`,
      published_at: `gte.${new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)}`,
    }))
  );
  const trendsP = Promise.all(
    years.flatMap(y => domains.map(d =>
      restCount("papers", { ...baseFeed, year: `eq.${y}`, domains: `cs.{${d}}` })
        .then(count => ({ year: y, domain: d, count }))
    ))
  );

  const [total, domainCounts, recentTotal, recentDomain, trendsFlat] =
    await Promise.all([totalP, domainCountsP, recentP, recentDomainP, trendsP]);

  const trends = years.map(y => ({
    year: y,
    counts: Object.fromEntries(domains.map((d, i) => [d, trendsFlat.find(t => t.year === y && t.domain === d)?.count || 0])),
  }));

  return {
    total,
    domains: Object.fromEntries(domains.map((d, i) => [d, domainCounts[i]])),
    recent: {
      total: recentTotal,
      domains: Object.fromEntries(domains.map((d, i) => [d, recentDomain[i]])),
    },
    trends,
  };
}

// 取热门 task 标签：随机抽样近期论文，前端聚合
export async function fetchTrendingTopics(domain = null, limit = 5) {
  const params = {
    select: "tasks,domains",
    source: "eq.arxiv",
    limit: "500",
    order: "published_at.desc.nullslast",
  };
  if (domain) params.domains = `cs.{${domain}}`;
  const rows = await restGet("papers", params);
  const counter = {};
  rows.forEach(r => (r.tasks || []).forEach(t => { counter[t] = (counter[t] || 0) + 1; }));
  return Object.entries(counter)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

// 获取精选论文中的 venue 列表（按 tier 过滤），用于下拉联动
export async function listVenues(tier = "") {
  const params = {
    select: "venue,venue_tier",
    source: "in.(s2,pubmed)",
    limit: "1000",
    "venue": "not.is.null",
  };
  if (tier) params.venue_tier = `eq.${tier}`;
  const rows = await restGet("papers", params);
  // 按 tier 分组，统计每个 venue 的数量
  const map = {};
  rows.forEach(r => {
    if (!r.venue) return;
    if (!map[r.venue]) map[r.venue] = { venue: r.venue, tier: r.venue_tier, count: 0 };
    map[r.venue].count++;
  });
  return Object.values(map).sort((a, b) => b.count - a.count);
}

export async function getPaper(id) {
  const rows = await restGet("papers", { select: "*", id: `eq.${id}`, limit: 1 });
  return rows[0] || null;
}
