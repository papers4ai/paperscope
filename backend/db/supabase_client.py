"""Supabase 客户端封装。

用服务端 KEY (service_role) 做写入，前端用 anon key。
"""

from __future__ import annotations
import os
from collections import defaultdict
from functools import lru_cache
from supabase import Client, create_client
from dotenv import load_dotenv

load_dotenv()

PAPER_CLASSIFICATION_FIELDS = ("domains", "tasks", "topics", "paper_type")
PAPER_SUMMARY_FIELDS = ("summary_zh", "summary_en", "insights", "insights_en")


@lru_cache(maxsize=1)
def get_client() -> Client:
    """后端服务用的 client，使用 service_role key (绕过 RLS)。"""
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_KEY")
    if not url or not key:
        raise RuntimeError("SUPABASE_URL / SUPABASE_SERVICE_KEY 未设置 (检查 .env)")
    return create_client(url, key)


def upsert_papers(papers: list[dict], chunk: int = 500) -> int:
    """批量写入/更新 papers 表。返回写入条数。"""
    if not papers:
        return 0
    client = get_client()
    total = 0
    for i in range(0, len(papers), chunk):
        # PostgREST requires uniform keys. Keep omitted columns out of the
        # entire request so existing values survive while inserts use defaults.
        groups: dict[frozenset[str], list[dict]] = defaultdict(list)
        for paper in papers[i : i + chunk]:
            groups[frozenset(paper)].append(paper)
        for batch in groups.values():
            client.table("papers").upsert(batch, on_conflict="id").execute()
            total += len(batch)
    return total


def _fetch_paper_fields(ids: list[str], fields: tuple[str, ...], chunk: int) -> dict[str, dict]:
    if not ids:
        return {}
    client = get_client()
    ids = list(dict.fromkeys(ids))
    columns = ",".join(("id", *fields))
    out = {}
    for i in range(0, len(ids), chunk):
        batch_ids = ids[i : i + chunk]
        rows = (
            client.table("papers")
            .select(columns)
            .in_("id", batch_ids)
            .execute()
            .data
        )
        out.update((row["id"], row) for row in rows)
    return out


def fetch_existing_enrichment(
    ids: list[str], *, include_summaries: bool = False, chunk: int = 200
) -> dict[str, dict]:
    """批量查询现有论文的分类，按需包含双语解读字段。"""
    fields = PAPER_CLASSIFICATION_FIELDS
    if include_summaries:
        fields += PAPER_SUMMARY_FIELDS
    return _fetch_paper_fields(ids, fields, chunk)


def fetch_existing_topics(ids: list[str], chunk: int = 200) -> dict[str, list]:
    """返回已有且非空的 topics，格式为 {id: topics}。"""
    rows = _fetch_paper_fields(ids, ("topics",), chunk)
    return {pid: row["topics"] for pid, row in rows.items() if row.get("topics")}


def snapshot_stats(rows: list[dict]) -> int:
    """写入每周引用快照 (paper_id, snapshot_date, citation_count)。"""
    if not rows:
        return 0
    client = get_client()
    client.table("paper_stats").upsert(
        rows, on_conflict="paper_id,snapshot_date"
    ).execute()
    return len(rows)
