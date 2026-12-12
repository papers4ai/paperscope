const SVG_NS = "http://www.w3.org/2000/svg";
const SPRITE_URL = new URL("../icons/research-logos.svg", import.meta.url);

export const DEFAULT_RESEARCH_LOGO = "compass";
export const RESEARCH_LOGOS = [
  { id: "compass", en: "Compass", zh: "指南针" },
  { id: "layers", en: "Layers", zh: "叠层" },
  { id: "orbit", en: "Orbit", zh: "轨道" },
  { id: "brain", en: "Brain", zh: "大脑" },
  { id: "heart-pulse", en: "Heartbeat", zh: "心电" },
  { id: "microscope", en: "Microscope", zh: "显微镜" },
  { id: "dna", en: "DNA", zh: "DNA" },
  { id: "leaf", en: "Leaf", zh: "叶片" },
  { id: "satellite", en: "Satellite", zh: "卫星" },
  { id: "robot", en: "Robot", zh: "机器人" },
  { id: "circuit", en: "Chip", zh: "芯片" },
  { id: "wave", en: "Signal", zh: "波形" },
  { id: "network", en: "Network", zh: "网络" },
  { id: "book", en: "Book", zh: "书籍" },
  { id: "map", en: "Map", zh: "地图" },
  { id: "sparkle", en: "Spark", zh: "星芒" },
];

const SELECTABLE_IDS = new Set(RESEARCH_LOGOS.map(({ id }) => id));

export function normalizeResearchLogo(value) {
  return SELECTABLE_IDS.has(value) ? value : DEFAULT_RESEARCH_LOGO;
}

export function createResearchLogo(document, value) {
  const id = value === "arxiv" ? value : normalizeResearchLogo(value);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "research-logo-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.65");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `${SPRITE_URL}#${id}`);
  svg.append(use);
  return svg;
}
