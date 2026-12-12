"""Build small paper previews and content revisions for a static deployment."""

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import re

PREVIEW_LIMIT = 60
CURATED_DOMAINS = ("world_model", "physical_ai", "medical_ai")


def canonical_id(paper_id):
    match = re.fullmatch(r"(?:arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?", paper_id)
    return f"arxiv:{match[1]}" if match else paper_id


def publication_key(paper):
    return str(paper.get("published") or paper.get("published_at") or ""), paper["id"]


def merge_preview(current, papers):
    candidates = sorted(
        [*current, *(p for p in papers if isinstance(p, dict) and isinstance(p.get("id"), str))],
        key=publication_key,
        reverse=True,
    )
    unique = {}
    for paper in candidates:
        key = canonical_id(paper["id"])
        if key not in unique:
            unique[key] = paper
        if len(unique) == PREVIEW_LIMIT:
            break
    return list(unique.values())


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def build_indexes(data_dir, output_dir=None):
    output_dir = output_dir or data_dir
    output_dir.mkdir(parents=True, exist_ok=True)
    feed_paths = sorted((p for p in data_dir.glob("papers_*.json")
                         if re.fullmatch(r"papers_\d{4}\.json", p.name)), reverse=True)
    index = {"version": 1, "feed": {}, "previews": {}, "revisions": {}, "venue_counts": {}}
    manifest_path = data_dir / "papers_curated_manifest.json"
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    index["revisions"][manifest_path.name] = sha256(manifest_bytes).hexdigest()[:16]

    def read_shard(path):
        raw = path.read_bytes()
        index["revisions"][path.name] = sha256(raw).hexdigest()[:16]
        records = json.loads(raw)
        if not isinstance(records, list):
            raise ValueError(f"Expected paper list in {path.name}")
        return records

    previews = defaultdict(list)
    feed_metadata = {}
    for path in feed_paths:
        index["feed"][path.stem[-4:]] = path.name
        papers = read_shard(path)
        previews["feed"] = merge_preview(previews["feed"], papers)
        for paper in papers:
            if isinstance(paper, dict) and isinstance(paper.get("id"), str):
                paper_id = canonical_id(paper["id"])
                published = publication_key(paper)[0][:10]
                previous = feed_metadata.get(paper_id)
                if previous is None or published > previous[0]:
                    feed_metadata[paper_id] = (published, paper.get("_domains") or [], paper.get("_tasks") or [])

    recent_cutoff = (datetime.now(timezone.utc).date() - timedelta(days=14)).isoformat()
    task_counts = {domain: {} for domain in CURATED_DOMAINS}
    for published, domains, tasks in feed_metadata.values():
        for domain in set(domains).intersection(task_counts):
            for task in set(tasks):
                entry = task_counts[domain].setdefault(task, {"total": 0, "recent": Counter()})
                entry["total"] += 1
                if published >= recent_cutoff:
                    entry["recent"][published] += 1
    index["task_counts"] = task_counts

    for domain in CURATED_DOMAINS:
        venue_by_paper = {}
        for year, months in sorted(manifest.get(domain, {}).items(), reverse=True):
            for month in sorted(months, reverse=True):
                path = data_dir / f"papers_curated_{domain}_{int(year):04d}_{int(month):02d}.json"
                papers = read_shard(path)
                for paper in papers:
                    if isinstance(paper, dict) and isinstance(paper.get("id"), str) and paper.get("venue"):
                        venue_by_paper.setdefault(canonical_id(paper["id"]), paper["venue"])
                key = f"curated:{domain}"
                previews[key] = merge_preview(previews[key], papers)
        index["venue_counts"][domain] = Counter(venue_by_paper.values())
        previews["curated:all"] = merge_preview(previews["curated:all"], previews[f"curated:{domain}"])

    for key, records in previews.items():
        path = output_dir / f"papers_preview_{key.replace(':', '_')}.json"
        write_json(path, records)
        index["previews"][key] = path.name
        index["revisions"][path.name] = sha256(path.read_bytes()).hexdigest()[:16]

    write_json(output_dir / "paper_index.json", index)
    return index


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path, default=Path("frontend/data"))
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    result = build_indexes(args.data_dir, args.output_dir)
    print(f"Built {len(result['previews'])} previews and {len(result['revisions'])} file revisions.")
