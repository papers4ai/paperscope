// GitHub Pages supplies the published config. Local previews opt into a test project.
let config = window.__PAPERSCOPE_CONFIG__;
if (!config && ["localhost", "127.0.0.1", "[::1]"].includes(window.location?.hostname)) {
  try {
    const response = await fetch(new URL("../../data/config.local.json", import.meta.url), { cache: "no-store" });
    if (response.ok) config = await response.json();
  } catch (error) {
    console.warn("Local Supabase configuration is unavailable", error);
  }
}
export const SUPABASE_URL = config?.SUPABASE_URL || "";
export const SUPABASE_ANON_KEY = config?.SUPABASE_ANON_KEY || "";

// 供详情面板 fallback 使用（Supabase 没存完整摘要）
export const S2_PAPER_API = "https://api.semanticscholar.org/graph/v1/paper";

export const DOMAINS = {
  world_model: { label: "World Model", icon: "🌍" },
  physical_ai: { label: "Physical AI", icon: "🤖" },
  medical_ai:  { label: "Medical AI",  icon: "🏥" },
};
