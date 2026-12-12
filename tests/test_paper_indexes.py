import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts.build_paper_indexes import PREVIEW_LIMIT, build_indexes


class PaperIndexesTest(unittest.TestCase):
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
