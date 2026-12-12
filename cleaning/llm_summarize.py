"""Generate bilingual summaries and insights through an OpenAI-compatible API.

Optional overrides include LLM_CACHE_FILE_SUM, LLM_BATCH_SIZE_SUM (default 4),
LLM_CONCURRENCY (default 10), and LLM_SUMMARY_FORCE.
"""

import asyncio
import os
import re
from typing import Dict, List, Optional

from cleaning.llm_runtime import LLMRun, LLMRunError, get_batch_limits, get_llm_api_keys, request_json

DEFAULT_CACHE_FILE = "output/llm_summary_cache.json"
# Bump this when the prompt or result contract changes.
PROMPT_VERSION = "summary-bilingual-v1"
SUMMARY_FIELDS = ("summary_zh", "summary_en", "insights", "insights_en")


def _build_prompt(papers: List[Dict]) -> str:
    """生成 batch prompt 让 LLM 同时解读多篇论文（中英双语）。"""
    papers_text = "\n\n".join(
        f"[{i+1}] Title: {p.get('title', '')}\nAbstract: {p.get('abstract', '')[:800]}"
        for i, p in enumerate(papers)
    )
    return f"""You are a research paper assistant. For each paper below, generate **both** Chinese and English versions:
1. summary_zh / summary_en: 3-sentence summary covering research problem, method, and main results (each sentence 30-60 chars in zh, 60-120 chars in en)
2. insights_zh / insights_en: 3 key insights, each one sentence (novelty / methodological highlight / experimental finding)

Papers:
{papers_text}

Return a JSON array of length exactly {len(papers)}, in input order:
[
  {{
    "index": 1,
    "title": "<copy the paper's title VERBATIM, used to align your output back to the input>",
    "summary_zh": "本文研究...。方法上...。实验表明...。",
    "summary_en": "This paper studies... The method... Experiments show...",
    "insights_zh": ["创新点：...", "方法亮点：...", "关键发现：..."],
    "insights_en": ["Novelty: ...", "Method highlight: ...", "Key finding: ..."]
  }}
]

Requirements:
- index/title: index is the input number; title MUST be copied verbatim from the matching paper above (this is how each result is matched back — a wrong title attaches the summary to the wrong paper)
- summary_zh: 简体中文 3 句，每句独立成意，中性客观（专有名词如 NeRF / Transformer 可保留英文）
- summary_en: English, 3 sentences, parallel structure to summary_zh
- insights_*: exactly 3 entries each, focus on one takeaway each, do not repeat summary
- zh and en should convey the SAME content (one is not a literal translation of the other, but the meaning matches)
- Output ONLY the JSON array, no markdown fences, no explanation."""


def _norm_title(t: str) -> str:
    """小写 + 去掉所有非字母数字，便于鲁棒比对（容忍标点/空格/大小写差异）。"""
    return re.sub(r"[^a-z0-9]", "", (t or "").lower())


def _title_match(a: str, b: str) -> bool:
    """判断两个标题是否指同一篇：规范化后相等 / 一方是另一方前缀（容忍截断）/ 词集高度重叠。"""
    na, nb = _norm_title(a), _norm_title(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    # 容忍模型截断标题：取较短一方至少 15 字符作为前缀比对
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter) >= 15 and longer.startswith(shorter):
        return True
    # 词集 Jaccard（防止轻微改写/漏词）
    wa = set(re.findall(r"[a-z0-9]+", (a or "").lower()))
    wb = set(re.findall(r"[a-z0-9]+", (b or "").lower()))
    if wa and wb:
        inter = len(wa & wb)
        union = len(wa | wb)
        if union and inter / union >= 0.6:
            return True
    return False


def _resolve_result_pos(
    result: Dict, result_k: int, n_results: int, batch_papers: List[Dict]
) -> Optional[int]:
    """把一条 LLM 返回结果对应回 batch 内的论文下标（0-based）。

    优先用模型回显的 title 做内容级匹配，避免单纯信任 index 导致张冠李戴：
      1. title 命中唯一论文 → 用它
      2. 有 title 但 batch 里没有任何匹配 → 判为越界/幻觉结果，返回 None（宁可丢弃也不污染）
      3. 无 title / title 歧义 → 退回 index 提示，再退回位置序 k
    """
    title = result.get("title")
    rtitle = title.strip() if isinstance(title, str) else ""
    candidates = None
    if rtitle:
        candidates = [i for i, bp in enumerate(batch_papers)
                      if _title_match(rtitle, bp.get("title", ""))]
        if len(candidates) == 1:
            return candidates[0]
        if not candidates:
            return None  # 标题对不上任何输入论文 → 不要安插到别人头上
        # 标题歧义时，只允许用 index/位置在符合标题的论文中消歧。
    idx = result.get("index")
    if (type(idx) is int and 1 <= idx <= len(batch_papers)
            and (candidates is None or idx - 1 in candidates)):
        return idx - 1
    if (n_results == len(batch_papers) and 0 <= result_k < len(batch_papers)
            and (candidates is None or result_k in candidates)):
        return result_k
    return None


def summary_value_is_present(value) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, list):
        return any(isinstance(item, str) and item.strip() for item in value)
    return False


def summary_is_complete(entry: Dict) -> bool:
    return (
        isinstance(entry, dict)
        and all(isinstance(entry.get(field), str) and summary_value_is_present(entry[field])
                for field in SUMMARY_FIELDS[:2])
        and all(isinstance(entry.get(field), list) and summary_value_is_present(entry[field])
                for field in SUMMARY_FIELDS[2:])
    )


def _summary_result(result: Dict) -> Dict:
    values = {
        "summary_zh": result.get("summary_zh") or result.get("summary"),
        "summary_en": result.get("summary_en"),
        "insights": result.get("insights_zh") or result.get("insights"),
        "insights_en": result.get("insights_en"),
    }
    payload = {
        field: values[field].strip()
        for field in SUMMARY_FIELDS[:2] if isinstance(values[field], str) and values[field].strip()
    }
    for field in SUMMARY_FIELDS[2:]:
        if isinstance(values[field], list):
            insights = [item.strip() for item in values[field] if isinstance(item, str) and item.strip()]
            if insights:
                payload[field] = insights[:3]
    return payload


def _apply_summary(paper: Dict, payload: Dict, force: bool) -> None:
    for field in SUMMARY_FIELDS:
        existing = paper.get(field)
        if force or not isinstance(existing, type(payload[field])) or not summary_value_is_present(existing):
            paper[field] = payload[field]


async def _summarize_batch_async(papers: List[Dict], client, model: str) -> list:
    return await request_json(
        client, model, _build_prompt(papers),
        tokens=max(3000, len(papers) * 750 + 500), temperature=0.3,
    )


async def summarize_papers_async(papers: List[Dict]) -> List[Dict]:
    """Generate complete bilingual summaries while retaining published fields."""
    api_keys = get_llm_api_keys()
    if not api_keys:
        print("[llm summarize] skipped=no_credentials", flush=True)
        return papers

    run = LLMRun("summarize", PROMPT_VERSION, os.environ.get("LLM_CACHE_FILE_SUM") or DEFAULT_CACHE_FILE, api_keys)
    force = bool(os.environ.get("LLM_SUMMARY_FORCE"))
    preexisting = cache_hits = 0
    pending = []
    for i, paper in enumerate(papers):
        if not force and summary_is_complete(paper):
            preexisting += 1
            continue
        cached = run.cache.get(paper.get("id"))
        if not force and summary_is_complete(cached):
            _apply_summary(paper, _summary_result(cached), force=False)
            cache_hits += 1
        else:
            pending.append((i, paper))

    generated = set()
    partials = {}
    retried = 0

    def accept(batch, results) -> None:
        batch_papers = [paper for _, paper in batch]
        for position, result in enumerate(results):
            if not isinstance(result, dict):
                continue
            index = _resolve_result_pos(result, position, len(results), batch_papers)
            if index is None:
                continue
            paper_index, paper = batch[index]
            payload = _summary_result(result)
            if not payload or paper_index in generated:
                continue
            partial = partials.setdefault(paper_index, {})
            partial.update(payload)
            if summary_is_complete(partial):
                run.cache_result(paper.get("id"), partial)
                _apply_summary(paper, partial, force)
                generated.add(paper_index)
                del partials[paper_index]

    failed = True
    try:
        if pending:
            batch_size, concurrency, save_every = get_batch_limits("LLM_BATCH_SIZE_SUM", 4)
            await run.run_batches(
                pending, batch_size, concurrency, _summarize_batch_async, accept, save_every=save_every,
            )
            leftover = [(i, paper) for i, paper in pending if i not in generated]
            retried = len(leftover)
            if leftover:
                retry_batch = max(1, batch_size // 2)
                print(
                    f"[llm summarize] retrying={retried} batch_size={retry_batch} "
                    "reason=incomplete_bilingual_result",
                    flush=True,
                )
                await run.run_batches(
                    leftover, retry_batch, concurrency, _summarize_batch_async, accept,
                    save_every=save_every, show_progress=False,
                )
            run.flush_cache()
            if not generated:
                raise LLMRunError("summarize: no complete bilingual results for pending papers")
        failed = False
    finally:
        run.report(pending=len(pending), preexisting=preexisting, cache_hits=cache_hits,
                   success=len(generated), retried=retried, incomplete=len(partials), failed=failed)
    return papers


def summarize_papers(papers: List[Dict]) -> List[Dict]:
    """Sync wrapper."""
    return asyncio.run(summarize_papers_async(papers))
