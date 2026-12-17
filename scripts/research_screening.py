"""Screen public papers locally. Only public paper vectors enter the Actions cache."""
import unicodedata
import sqlite3
import time
from contextlib import closing
from pathlib import Path

MODEL = "BAAI/bge-small-en-v1.5"
# Lower scores bypass GLM only when the English topic has no literal hit.
REVIEW_THRESHOLD = 0.50
DISPLAY_THRESHOLD = 0.60


def keyword_hits(direction, papers):
    terms = [direction["name"], *(direction.get("keywords") or [])]
    # Same normalized literal substring matching as the browser's createDirectionMatcher.
    keys = {" ".join(unicodedata.normalize("NFKC", term).lower().split()) for term in terms}
    keys.discard("")
    return {p.id for p in papers
            if any(key in p.normalized_title or key in p.normalized_abstract for key in keys)}


def screen(papers, directions, fingerprints, cache_dir, deadline):
    import numpy as np
    from fastembed import TextEmbedding

    cache = Path(cache_dir)
    cache.mkdir(parents=True, exist_ok=True)
    model = TextEmbedding(MODEL, cache_dir=str(cache / "model"), threads=2)
    queries = []
    for direction in directions:
        name = direction["name"]
        hints = ", ".join(direction.get("keywords") or [])
        queries.append(name + (" (" + hints + ")" if hints else ""))
    matrix = np.stack(list(model.query_embed(queries)))
    with closing(sqlite3.connect(cache / "bge-v1.sqlite")) as db:
        db.execute("CREATE TABLE IF NOT EXISTS vectors (digest TEXT PRIMARY KEY, vector BLOB)")
        for start in range(0, len(papers), 256):
            if time.monotonic() >= deadline:
                break
            batch = papers[start:start + 256]
            vectors = {}
            missing = {}
            for paper in batch:
                digest = fingerprints[paper.id]
                row = db.execute("SELECT vector FROM vectors WHERE digest=?", (digest,)).fetchone()
                if row:
                    vectors[digest] = np.frombuffer(row[0], dtype=np.float32)
                else:
                    missing[digest] = paper.title[:320] + ". " + paper.abstract[:320]
            if missing:
                with db:
                    for digest, vector in zip(missing, model.embed(missing.values(), batch_size=24), strict=True):
                        vectors[digest] = vector
                        db.execute("INSERT OR REPLACE INTO vectors VALUES (?, ?)", (digest, vector.tobytes()))
                (cache / "updated").touch()
            scores = np.stack([vectors[fingerprints[p.id]] for p in batch]) @ matrix.T
            for paper, row in zip(batch, scores):
                yield paper.id, row
