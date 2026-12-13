import json
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts.build_paper_indexes import PREVIEW_LIMIT, build_indexes


class PaperIndexesTest(unittest.TestCase):
    def test_daily_match_source_uses_archive_deduplication_and_keeps_matchable_text(self):
        class FixedDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime(2026, 12, 12, 16, 5, tzinfo=timezone.utc).astimezone(tz)

        with TemporaryDirectory() as temp:
            data = Path(temp)
            (data / "papers_curated_manifest.json").write_text("{}", encoding="utf-8")
            (data / "papers_2026.json").write_text(json.dumps([
                {"id": "2611.12345", "published": "2026-11-13", "title": "Extended"},
                {"id": "2608.12345", "published": "2026-08-13", "title": "Old"},
                {"id": "2612.12345v1", "published": "2026-12-13", "title": "Replaced"},
                {"id": "arXiv:2612.12345v2", "published": "2026-12-13", "title": "Winner",
                 "abstract_short": "Matchable excerpt", "abstract_excerpt": "Fallback"},
                {"id": "2612.12346v1", "published": "2026-12-13", "title": "Moved"},
                {"id": "2612.12346v2", "published": "2026-12-11", "title": "Outside window"},
                {"id": "2612.12347", "published_at": "2026-12-14T09:30:00Z",
                 "title": "Tomorrow", "abstract_excerpt": "Usable text"},
            ]), encoding="utf-8")

            with patch("scripts.build_paper_indexes.datetime", FixedDateTime):
                index = build_indexes(data)

            source = index["feed_daily"]
            self.assertEqual((source["start"], source["end"]), ("2026-12-12", "2026-12-14"))
            self.assertIn(source["file"], index["revisions"])
            self.assertEqual(index["feed_stats"]["recent_by_date"]["2026-12-13"], 1)
            self.assertEqual(json.loads((data / source["file"]).read_text()), [
                {"published": "2026-12-13", "title": "Winner", "abstract": "Matchable excerpt"},
                {"published": "2026-12-14", "title": "Tomorrow", "abstract": "Usable text"},
            ])
            extended = index["previews"]["feed:extended"]
            self.assertEqual([row["title"] for row in json.loads((data / extended).read_text())], ["Extended"])
            recent = index["previews"]["feed:recent"]
            self.assertIn(recent, index["revisions"])
            self.assertEqual([row["title"] for row in json.loads((data / recent).read_text())],
                             ["Tomorrow", "Winner", "Outside window"])

    def test_shard_revisions_previews_and_unique_venue_counts(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            data = root / "data"
            data.mkdir()
            output = root / "output"

            def save(name, value):
                (data / name).write_text(json.dumps(value), encoding="utf-8")

            feed = [
                {"id": f"2026.{i:05}", "published": "2026-12-01", "title": f"Paper {i}"}
                for i in range(PREVIEW_LIMIT + 4)
            ]
            save("papers_2026.json", feed)
            save("papers_2025.json", [{"id": "2512.12555", "published": "2025-12-01"}])
            save("papers_curated_manifest.json", {"world_model": {"2026": [11, 12]}})
            save("papers_curated_world_model_2026_11.json",
                 [{"id": "arxiv:2611.12345v1", "venue": "Venue", "published": "2026-11-25"}])
            save("papers_curated_world_model_2026_12.json",
                 [{"id": "arxiv:2611.12345v2", "venue": "Venue", "published": "2026-12-01"}])

            index = build_indexes(data, output)
            preview = json.loads((output / index["previews"]["feed"]).read_text())
            self.assertEqual(len(preview), PREVIEW_LIMIT)
            self.assertTrue(all(p["published"].startswith("2026") for p in preview))
            self.assertEqual(index["venue_counts"]["world_model"], {"Venue": 1})
            self.assertEqual(set(index["feed"]), {"2025", "2026"})
            self.assertIn("papers_curated_manifest.json", index["revisions"])
            self.assertFalse((data / "paper_index.json").exists())

            save("papers_2026.json", feed[:-1])
            newer = build_indexes(data, output)
            self.assertNotEqual(index["revisions"]["papers_2026.json"], newer["revisions"]["papers_2026.json"])
            self.assertEqual(index["revisions"]["papers_2025.json"], newer["revisions"]["papers_2025.json"])
