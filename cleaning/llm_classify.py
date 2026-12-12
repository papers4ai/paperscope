"""
LLM-based paper classification using any OpenAI-compatible API.
- Replaces regex domain matching with semantic understanding
- Discovers dynamic subtopic tags instead of hardcoded task labels
- Caches results by provider, model and prompt version
- Concurrent async batching (Semaphore-controlled) for throughput

Supported providers (set env vars):
  智谱 GLM-4-Flash (free, recommended):
    LLM_API_KEY=<your_key>
    LLM_BASE_URL=https://open.bigmodel.cn/api/paas/v4
    LLM_MODEL=glm-4-flash

  DeepSeek (cheap):
    LLM_BASE_URL=https://api.deepseek.com/v1
    LLM_MODEL=deepseek-chat

  Gemini (free tier, OpenAI-compatible endpoint):
    LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
    LLM_MODEL=gemini-2.0-flash

  Groq (free tier):
    LLM_BASE_URL=https://api.groq.com/openai/v1
    LLM_MODEL=llama-3.3-70b-versatile
"""

import asyncio
import os
from typing import Dict, List

from cleaning.llm_runtime import LLMRun, LLMRunError, get_batch_limits, get_llm_api_keys, request_json

DEFAULT_CACHE_FILE = "output/llm_classify_cache.json"
# Bump this when the prompt or result contract changes.
PROMPT_VERSION = "classification-v1"

DOMAIN_DESCRIPTIONS = {
    "world_model": (
        "World Models (NARROW domain — only assign when the paper's CORE contribution "
        "is one of these): (a) video / scene / 4D generation or prediction (video diffusion, "
        "future-frame prediction, novel view synthesis); (b) 3D scene representations for "
        "embodied agents (NeRF, 3D Gaussian splatting, mesh-based reconstruction); "
        "(c) model-based reinforcement learning with explicit world/dynamics models; "
        "(d) learned simulators / sim-to-real for embodied agents or autonomous driving. "
        "DO NOT assign for: general LLMs, foundation models, conversational AI, RAG, "
        "generic representation learning, OCR / scene text, chart generation, code agents, "
        "multi-agent game theory, generic ML loss / architecture papers, neuroscience "
        "foundation models without a world-prediction component"
    ),
    "physical_ai": (
        "Physical AI (NARROW domain — only assign when the CORE contribution is one of): "
        "(a) physics-informed neural networks (PINN), neural operators (FNO, DeepONet); "
        "(b) robotics learning (manipulation, grasping, locomotion, policy learning); "
        "(c) embodied intelligence acting in a physical world; (d) physical simulation "
        "with learning (fluid, climate, molecular dynamics, materials). "
        "DO NOT assign for: pure-vision robotics datasets without learning, generic "
        "multi-agent systems, AI safety, code agents, software engineering"
    ),
    "medical_ai": (
        "Medical AI (only when CORE contribution is one of): (a) medical imaging analysis "
        "(CT/MRI/X-ray/ultrasound/histopathology); (b) cancer/tumor detection or "
        "segmentation; (c) drug discovery / therapeutic molecular design; (d) protein "
        "structure prediction for medical use; (e) clinical decision support / EHR / "
        "diagnosis; (f) surgical robotics; (g) medical VLMs / LLMs / agents for healthcare; "
        "(h) physiological / vital health monitoring. "
        "DO NOT assign for: generic biology, single-cell foundation models for basic "
        "research, EEG/neuroscience without clinical application, generic biometrics"
    ),
}

# 三大领域白名单 — LLM 偶尔会自创非白名单的 domain（如 environmental_science、
# biotechnology、climate_modeling 等），在写入前必须过滤掉，避免污染前端筛选。
DOMAIN_WHITELIST = set(DOMAIN_DESCRIPTIONS.keys())


def _build_prompt(papers: List[Dict]) -> str:
    papers_text = "\n\n".join(
        f"[{i+1}] Title: {p.get('title', '')}\nAbstract: {p.get('abstract', '')[:400]}"
        for i, p in enumerate(papers)
    )
    domains_desc = "\n".join(f"- {k}: {v}" for k, v in DOMAIN_DESCRIPTIONS.items())

    return f"""Classify each research paper and extract its specific research subtopics.

Domain definitions:
{domains_desc}

Papers to classify:
{papers_text}

Return a JSON array with exactly {len(papers)} objects, one per paper in order:
[
  {{
    "index": 1,
    "domains": ["world_model"],
    "topics": ["video diffusion model", "future frame prediction"],
    "type": "Method"
  }}
]

Rules:
- domains: subset of [world_model, physical_ai, medical_ai]. EMPTY list if the paper does NOT
  clearly belong to any of them.
  * BE CONSERVATIVE. Most arXiv papers are NOT in these 3 niches — empty list should be
    your common answer.
  * domains usually has 0 or 1 element. 2 is rare. Never assign all 3.
  * If the abstract mentions a topic only in passing (e.g. "we evaluate on video tasks"),
    that's NOT enough — only assign a domain if the paper's CORE contribution lives there.
  * False positives are much worse than false negatives — when in doubt, return [].
- topics: 2-4 specific research subtopics as lowercase strings (e.g. "3d gaussian splatting", "robotic grasping"). Be specific, not generic.
- type: "Method", "Dataset", or "Survey" only.

Return only valid JSON, no explanation."""


async def _classify_batch_async(papers: List[Dict], client, model: str) -> list:
    return await request_json(
        client, model, _build_prompt(papers),
        tokens=max(1500, len(papers) * 100 + 200), temperature=0.2,
    )


def _classification_result(result: Dict) -> Dict | None:
    if not isinstance(result, dict):
        return None
    domains = result.get("domains")
    topics = result.get("topics")
    paper_type = result.get("type")
    if not isinstance(domains, list) or not isinstance(topics, list):
        return None
    if paper_type not in ("Method", "Dataset", "Survey"):
        return None
    topics = [topic.lower().strip() for topic in topics if isinstance(topic, str) and topic.strip()]
    if not topics:
        return None
    return {
        "domains": [domain for domain in domains if isinstance(domain, str) and domain in DOMAIN_WHITELIST],
        "topics": topics,
        "type": paper_type,
    }


def _apply_classification(paper: Dict, classification: Dict) -> None:
    paper["_domains"] = classification["domains"]
    paper["_topics"] = classification["topics"]
    paper["type"] = classification["type"]


async def classify_papers_with_llm_async(papers: List[Dict]) -> List[Dict]:
    """Classify pending papers and preserve previously published topics."""
    api_keys = get_llm_api_keys()
    if not api_keys:
        print("[llm classify] skipped=no_credentials", flush=True)
        return papers

    run = LLMRun("classify", PROMPT_VERSION, os.environ.get("LLM_CACHE_FILE") or DEFAULT_CACHE_FILE, api_keys)
    preexisting = cache_hits = 0
    pending = []
    for i, paper in enumerate(papers):
        if paper.get("_topics"):
            preexisting += 1
            continue
        cached = _classification_result(run.cache.get(paper.get("id")))
        if cached:
            _apply_classification(paper, cached)
            cache_hits += 1
        else:
            pending.append((i, paper))

    generated = set()

    def accept(batch, results) -> None:
        for result in results:
            payload = _classification_result(result)
            if not payload:
                continue
            index = result.get("index")
            if type(index) is not int or not 1 <= index <= len(batch):
                continue
            paper_index, paper = batch[index - 1]
            if paper_index in generated:
                continue
            _apply_classification(paper, payload)
            run.cache_result(paper.get("id"), payload)
            generated.add(paper_index)

    failed = True
    try:
        if pending:
            batch_size, concurrency, save_every = get_batch_limits("LLM_BATCH_SIZE", 30)
            await run.run_batches(
                pending, batch_size, concurrency, _classify_batch_async, accept, save_every=save_every,
            )
            run.flush_cache()
            if not generated:
                raise LLMRunError("classify: no valid classifications for pending papers")
        failed = False
    finally:
        run.report(pending=len(pending), preexisting=preexisting, cache_hits=cache_hits,
                   success=len(generated), failed=failed)
    return papers


def classify_papers_with_llm(papers: List[Dict]) -> List[Dict]:
    """Sync wrapper. Use the async API from a running event loop."""
    return asyncio.run(classify_papers_with_llm_async(papers))
