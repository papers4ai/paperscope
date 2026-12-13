"""Build small paper previews and content revisions for a static deployment."""

import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
from zoneinfo import ZoneInfo

PREVIEW_LIMIT = 60
RECENT_PREVIEW_DAYS = 9
CURATED_DOMAINS = ("world_model", "physical_ai", "medical_ai")


def canonical_id(paper_id):
    bare = re.sub(r"^(?:arxiv:\s*|https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/)", "", paper_id.strip(), flags=re.I)
    bare = re.sub(r"\.pdf$", "", bare, flags=re.I)
    match = re.fullmatch(r"(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?/\d{7})(?:v\d+)?", bare, re.I)
    return f"arxiv:{match[1].lower()}" if match else paper_id


def publication_key(paper):
    return str(paper.get("published") or paper.get("published_at") or ""), paper["id"]


def publication_day(published):
    try:
        return date.fromisoformat(published[:10])
    except ValueError:
        return None


def paper_stats(papers_by_id):
    cutoff = datetime.now(timezone.utc).date() - timedelta(days=45)
    years = Counter()
    daily = Counter()
    for _, published, year in papers_by_id.values():
        published_day = publication_day(published)
        if published_day:
            year = published_day.year
            if published_day >= cutoff:
                daily[published_day.isoformat()] += 1
        if isinstance(year, str) and year.isdigit():
            year = int(year)
        if isinstance(year, int) and 1000 <= year <= 9999:
            years[year] += 1
    return {
        "total": len(papers_by_id),
        "years": [{"year": year, "count": count} for year, count in sorted(years.items())],
        "recent_by_date": daily,
    }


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
    feed_daily = {}
    feed_recent = {}
    feed_extended = {}

    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    daily_start = (today - timedelta(days=1)).isoformat()
    daily_end = (today + timedelta(days=1)).isoformat()
    extended_start = (today - timedelta(days=89)).isoformat()
    recent_start = (today - timedelta(days=RECENT_PREVIEW_DAYS)).isoformat()
    for path in feed_paths:
        index["feed"][path.stem[-4:]] = path.name
        papers = read_shard(path)
        previews["feed"] = merge_preview(previews["feed"], papers)
        for paper in papers:
            if isinstance(paper, dict) and isinstance(paper.get("id"), str):
                paper_id = canonical_id(paper["id"])
                published = publication_key(paper)[0]
                version = re.search(r"v(\d+)$", paper["id"])
                priority = (int(version[1]) if version else float("inf"), published)
                previous = feed_metadata.get(paper_id)
                if previous is None or priority > previous[0]:
                    feed_metadata[paper_id] = (priority, published, paper.get("year"))
                    day = published[:10]
                    valid_day = publication_day(published)
                    if extended_start <= day < recent_start and valid_day:
                        feed_extended[paper_id] = paper
                    else:
                        feed_extended.pop(paper_id, None)
                    if recent_start <= day <= daily_end and valid_day:
                        feed_recent[paper_id] = paper
                    else:
                        feed_recent.pop(paper_id, None)
                    if daily_start <= day <= daily_end and valid_day:
                        abstract = paper.get("abstract") or paper.get("abstract_short") or paper.get("abstract_excerpt")
                        feed_daily[paper_id] = {
                            "published": day,
                            "title": paper.get("title") or "",
                            "abstract": abstract or "",
                        }
                    else:
                        feed_daily.pop(paper_id, None)
    index["feed_stats"] = paper_stats(feed_metadata)
    if feed_paths:
        previews["feed:extended"] = sorted(feed_extended.values(), key=publication_key, reverse=True)
        previews["feed:recent"] = sorted(feed_recent.values(), key=publication_key, reverse=True)
    daily_path = output_dir / "papers_preview_feed_daily.json"
    write_json(daily_path, list(feed_daily.values()))
    index["feed_daily"] = {"file": daily_path.name, "start": daily_start, "end": daily_end}
    index["revisions"][daily_path.name] = sha256(daily_path.read_bytes()).hexdigest()[:16]

    all_venues_by_paper = {}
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
        for paper_id, venue in venue_by_paper.items():
            all_venues_by_paper.setdefault(paper_id, venue)
        previews["curated:all"] = merge_preview(previews["curated:all"], previews[f"curated:{domain}"])
    index["venue_counts"]["all"] = Counter(all_venues_by_paper.values())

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
