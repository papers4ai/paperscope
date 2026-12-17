import io
import os
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend import main
from backend.db import supabase_client
from backend.pipeline.classify import enrich_many_async
from backend.scrapers import arxiv_scraper
from cleaning import llm_classify, llm_summarize
from cleaning.llm_runtime import LLMRunError


def make_candidate(pid, title="An architecture for prediction"):
    return {
        "id": pid,
        "source": "arxiv",
        "title": title,
        "abstract_excerpt": "We present a learning architecture.",
    }


class ArxivDailyReingestTests(unittest.IsolatedAsyncioTestCase):
    async def test_public_snapshot_precedes_database_lookup_and_can_be_exported(self):
        from scripts import export_papers
        item = make_candidate("arxiv:2612.12345", "Medical imaging with MRI for cancer diagnosis")
        item.update(published_at="2026-12-17", year=2026)
        with TemporaryDirectory() as directory:
            snapshot = Path(directory) / "snapshot.json"
            with patch.dict(os.environ, ARXIV_SNAPSHOT=str(snapshot)), \
                    patch.object(arxiv_scraper, "fetch_by_categories", return_value=[item]), \
                    patch.object(main, "fetch_existing_enrichment", side_effect=RuntimeError("offline")):
                with self.assertRaisesRegex(RuntimeError, "offline"):
                    await main.cmd_arxiv_daily()
            self.assertEqual(json.loads(snapshot.read_text()), [item])
            with patch.object(export_papers, "DATA_DIR", directory), \
                    patch.object(export_papers, "META", str(Path(directory) / "meta.json")), \
                    patch("sys.argv", ["export_papers", "--snapshot", str(snapshot)]), \
                    patch("subprocess.run"), patch.object(supabase_client, "get_client", side_effect=AssertionError):
                self.assertEqual(export_papers.main(), 0)
                self.assertEqual(export_papers.main(), 0)
                rows = json.loads((Path(directory) / "papers_2026.json").read_text())
                self.assertEqual([r["id"] for r in rows], ["2612.12345"])

    async def test_overlap_preserves_existing_enrichment_and_fills_missing_fields(self):
        complete = {
            "id": "complete",
            "domains": ["medical_ai"],
            "tasks": [],
            "topics": ["existing topic"],
            "paper_type": "Dataset",
            "summary_zh": "已有摘要",
            "summary_en": "Existing summary",
            "insights": ["已有解读"],
            "insights_en": ["Existing insight"],
        }
        partial = {
            **complete,
            "id": "partial",
            "paper_type": None,
            "summary_en": " ",
            "insights_en": [],
        }
        excluded = {**complete, "id": "excluded", "domains": []}
        no_result = {**complete, "id": "no-result", "summary_en": None}
        previous = {row["id"]: row for row in (complete, partial, excluded, no_result)}
        candidates = [
            {**make_candidate("complete", "A world model survey"), "summary_en": None},
            make_candidate("partial"),
            make_candidate("excluded", "A world model survey"),
            make_candidate("no-result"),
            make_candidate("new"),
        ]

        async def classify(inputs):
            self.assertEqual([row["id"] for row in inputs], ["partial", "new"])
            for row in inputs:
                row.update(_domains=["physical_ai"], _topics=["new topic"], type="Survey")

        async def summarize(inputs):
            self.assertEqual([row["id"] for row in inputs], ["partial", "no-result", "new"])
            for row in (inputs[0], inputs[2]):
                row.update(
                    summary_zh="新摘要", summary_en="New summary",
                    insights=["新解读"], insights_en=["New insight"],
                )
            inputs[1].update(summary_en="", insights_en=[])

        with (
            patch.object(arxiv_scraper, "fetch_by_categories", return_value=candidates),
            patch.object(main, "get_llm_api_keys", return_value=["test-key"]),
            patch.object(main, "fetch_existing_enrichment", return_value=previous) as lookup,
            patch.object(llm_classify, "classify_papers_with_llm_async", side_effect=classify),
            patch.object(llm_summarize, "summarize_papers_async", side_effect=summarize),
            patch.object(main, "upsert_papers", return_value=4) as upsert,
            redirect_stdout(io.StringIO()) as output,
        ):
            await main.cmd_arxiv_daily(date_from="2026-01-01")

        lookup.assert_called_once_with([row["id"] for row in candidates], include_summaries=True)
        writes = {row["id"]: row for row in upsert.call_args.args[0]}
        self.assertEqual(set(writes), {"complete", "partial", "no-result", "new"})
        for pid in ("complete", "no-result"):
            self.assertEqual(
                writes[pid].keys() & (complete.keys() - {"id"}), set()
            )
        self.assertEqual(writes["complete"]["title"], "A world model survey")
        self.assertEqual(writes["partial"]["paper_type"], "Survey")
        self.assertEqual(writes["partial"]["summary_en"], "New summary")
        self.assertEqual(writes["partial"]["insights_en"], ["New insight"])
        self.assertEqual(
            writes["partial"].keys() & (complete.keys() - {"id"}),
            {"paper_type", "summary_en", "insights_en"},
        )
        self.assertEqual(writes["new"]["domains"], ["physical_ai"])
        self.assertEqual(writes["new"]["topics"], ["new topic"])
        self.assertIn("upserted 4\n[arxiv] saved summary updates for 2 papers", output.getvalue())

    async def test_failed_persistence_does_not_report_saved_summaries(self):
        candidate = make_candidate("new", "A world model survey")

        async def summarize(inputs):
            inputs[0]["summary_zh"] = "摘要"

        with (
            patch.object(arxiv_scraper, "fetch_by_categories", return_value=[candidate]),
            patch.object(main, "get_llm_api_keys", return_value=["test-key"]),
            patch.object(main, "fetch_existing_enrichment", return_value={}),
            patch.object(llm_classify, "classify_papers_with_llm_async", new_callable=AsyncMock),
            patch.object(llm_summarize, "summarize_papers_async", side_effect=summarize),
            patch.object(main, "upsert_papers", side_effect=RuntimeError("write failed")),
            redirect_stdout(io.StringIO()) as output,
        ):
            with self.assertRaisesRegex(RuntimeError, "write failed"):
                await main.cmd_arxiv_daily(date_from="2026-01-01")

        self.assertNotIn("saved summary updates", output.getvalue())

    async def test_lookup_failure_aborts_before_classification_or_write(self):
        with (
            patch.object(arxiv_scraper, "fetch_by_categories", return_value=[make_candidate("existing")]),
            patch.object(main, "fetch_existing_enrichment", side_effect=RuntimeError("read failed")),
            patch.object(main, "enrich_many_async", new_callable=AsyncMock) as enrich,
            patch.object(main, "upsert_papers") as upsert,
        ):
            with self.assertRaisesRegex(RuntimeError, "read failed"):
                await main.cmd_arxiv_daily(date_from="2026-01-01")

        enrich.assert_not_awaited()
        upsert.assert_not_called()

    async def test_configured_llm_failure_propagates(self):
        with patch.object(
            llm_classify, "classify_papers_with_llm_async", side_effect=LLMRunError("invalid model")
        ):
            with self.assertRaisesRegex(LLMRunError, "invalid model"):
                await enrich_many_async([make_candidate("new")], existing_papers={})

    async def test_explicit_reclassification_skips_stored_data(self):
        previous = {
            "existing": {"domains": ["medical_ai"], "tasks": [],
                         "topics": ["stored"], "paper_type": "Method"}
        }

        async def classify(inputs):
            inputs[0].update(_topics=["reclassified"], type="Dataset")

        with patch.object(llm_classify, "classify_papers_with_llm_async", side_effect=classify) as llm:
            result = await enrich_many_async(
                [make_candidate("existing", "A world model survey")],
                skip_existing=False,
                existing_papers=previous,
            )

        llm.assert_awaited_once()
        self.assertEqual(result[0]["topics"], ["reclassified"])
        self.assertEqual(result[0]["paper_type"], "Dataset")
        self.assertNotIn("medical_ai", result[0]["domains"])


class SupabaseEnrichmentBatchTests(unittest.TestCase):
    def test_lookup_batches_ids_and_preserves_null_and_empty_fields(self):
        first = {"id": "a", "domains": [], "paper_type": None}
        second = {"id": "c", "summary_en": "Already present"}

        with patch.object(supabase_client, "get_client") as get_client:
            table = get_client.return_value.table.return_value
            filters = table.select.return_value
            request = filters.in_.return_value
            request.execute.side_effect = [
                SimpleNamespace(data=[first]),
                SimpleNamespace(data=[second]),
            ]
            found = supabase_client.fetch_existing_enrichment(
                ["a", "b", "a", "c"], include_summaries=True, chunk=2,
            )

        self.assertEqual(found, {"a": first, "c": second})
        self.assertEqual([call.args for call in filters.in_.call_args_list],
                         [("id", ["a", "b"]), ("id", ["c"])])
        self.assertEqual(
            table.select.call_args.args[0],
            "id,domains,tasks,topics,paper_type,summary_zh,summary_en,insights,insights_en",
        )

    def test_upsert_uses_uniform_keys_without_padding_sparse_rows(self):
        metadata = {"id": "a", "source": "arxiv", "title": "A"}
        summarized = {"id": "b", "source": "arxiv", "title": "B", "summary_en": "English"}
        explicit_null = {"id": "c", "source": "arxiv", "title": "C", "summary_en": None}

        with patch.object(supabase_client, "get_client") as get_client:
            table = get_client.return_value.table.return_value
            total = supabase_client.upsert_papers([metadata, summarized, explicit_null])

        self.assertEqual(total, 3)
        self.assertEqual([call.args[0] for call in table.upsert.call_args_list],
                         [[metadata], [summarized, explicit_null]])
        self.assertEqual(table.upsert.return_value.execute.call_count, 2)
