import json
import os
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from scripts import update_research_trends as trends


NOW = datetime(2026, 12, 12, 12, 25, tzinfo=timezone.utc)
MODEL = "test-model"
PROVIDER = "https://example.invalid/v1"
ID = "00000000-0000-4000-8000-000000000001"
REVISION = "2026-12-10T09:00:00.123456+00:00"


def paper(paper_id, title, day, abstract=""):
    return trends.Paper.from_feed(paper_id, {"title": title, "abstract": abstract}, date.fromisoformat(day))


def result():
    return [{"summary": {"zh": "本期新增论文。", "en": "Publications increased."},
             "findings": [{"zh": "样本包含公开论文。", "en": "The example is a public paper."}]}]


class FakeStore:
    def __init__(self, directions=(), rows=None, saved=True):
        self.direction_rows = list(directions)
        self.rows = rows or {}
        self.saved = saved
        self.calls = []

    def metadata(self):
        return self.rows

    def directions(self):
        return self.direction_rows

    def publish(self, params):
        self.calls.append(params)
        return self.saved


class TrendFeedTests(unittest.TestCase):
    def test_windows_follow_beijing_midnight_and_accept_complete_calendar_days(self):
        prior = trends.Window.last_completed(datetime(2026, 12, 11, 15, 59, tzinfo=timezone.utc))
        window = trends.Window.last_completed(datetime(2026, 12, 11, 16, 0, tzinfo=timezone.utc))
        self.assertEqual(prior.end, date(2026, 12, 10))
        self.assertEqual(window.end, date(2026, 12, 11))
        self.assertEqual(window.start, date(2026, 11, 12))
        self.assertEqual(window.previous_start, date(2026, 10, 13))
        self.assertEqual(trends.published_day("2026-12-11T16:00:00Z"), date(2026, 12, 12))
        self.assertEqual(trends.published_day("2026-12-11"), date(2026, 12, 11))
        self.assertIsNone(trends.published_day("2026-02-30"))

    def test_public_feed_deduplicates_versions_and_rejects_non_arxiv_ids(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "papers_2026.json").write_text(json.dumps([
                {"id": "2612.12345v1", "title": "Old title", "published": "2026-11-13"},
                {"id": "arXiv:2612.12345v3", "title": "Newest title", "published": "2026-12-05",
                 "abstract_excerpt": "Full-width ＣＴ scanner"},
                {"id": "arxiv:invalid", "title": "Malformed ID", "published": "2026-12-03"},
                {"id": "https://arxiv.org/pdf/hep-th/9901001v2.pdf", "title": "An old-ID paper",
                 "published": "2026-10-13"},
                {"id": "2612.12346v1", "title": "Old correction", "published": "2026-12-05"},
                {"id": "2612.12346", "title": "Corrected date", "published": "2026-12-12"},
            ]), encoding="utf-8")
            (path / "papers_preview_feed.json").write_text("malformed", encoding="utf-8")
            rows = trends.load_public_feed(path, trends.Window.last_completed(NOW))
        self.assertEqual([row.id for row in rows], ["hep-th/9901001", "2612.12345"])
        self.assertEqual(rows[1].title, "Newest title")
        self.assertTrue(rows[1].matches(("ct scanner",)))

    def test_matching_is_normalized_literal_or_and_has_field_boundaries(self):
        papers = [
            paper("2610.10001", "Outside window", "2026-10-12", "CT scanner"),
            paper("2610.10002", "Wide　ＣＴ\nScanner", "2026-10-13"),
            paper("2611.10003", "Denoising + enhancement", "2026-11-11"),
            paper("2611.10004", "Abstract only match", "2026-11-12", "a+ CT scanner"),
            paper("2612.10005", "CT", "2026-12-11", "scanner"),
            paper("2612.10006", "Today (incomplete)", "2026-12-12", "CT scanner"),
        ]
        window = trends.Window.last_completed(NOW)
        evidence = trends.collect_evidence(papers, window, ["\ufeffct scanner", "denoising + enhancement"])
        self.assertEqual(evidence["recent_count"], 1)
        self.assertEqual(evidence["previous_count"], 2)
        self.assertEqual([row["id"] for row in evidence["recent_evidence"]], ["2611.10004"])
        self.assertFalse(trends.collect_evidence(papers, window, ["Denoising . enhancement"])["previous_count"])
        self.assertEqual(trends.collect_evidence(papers, window, None)["recent_count"], 2)

    def test_sample_is_bounded_and_spans_the_period(self):
        items = [paper(f"2611.{i:05d}", f"Paper {i}", "2026-11-12", "a" * 3000) for i in range(25)]
        evidence = trends.collect_evidence(items, trends.Window.last_completed(NOW), None)
        self.assertEqual(evidence["recent_count"], 25)
        self.assertEqual(len(evidence["recent_evidence"]), trends.SOURCE_LIMIT)
        self.assertEqual(evidence["recent_evidence"][0]["id"], items[0].id)
        self.assertEqual(evidence["recent_evidence"][-1]["id"], items[-1].id)
        self.assertEqual(len(evidence["recent_evidence"][0]["abstract"]), 420)


class TrendWorkerTests(unittest.IsolatedAsyncioTestCase):
    def test_provider_configuration_rejects_invalid_urls_and_model_credentials(self):
        with patch.dict(os.environ, {"LLM_BASE_URL": "file:///tmp/", "LLM_MODEL": MODEL}, clear=True):
            with self.assertRaisesRegex(trends.TrendRunError, "invalid trend provider configuration"):
                trends.provider_config()
        with patch.dict(os.environ, {
            "LLM_BASE_URL": PROVIDER, "LLM_MODEL": "model-credential", "LLM_API_KEY": "credential",
        }, clear=True):
            with self.assertRaisesRegex(trends.TrendRunError, "invalid trend provider configuration"):
                trends.provider_config()

    async def test_publishes_global_and_private_evidence_without_sending_private_fields(self):
        seen = []

        async def analyze(prompt):
            seen.append(json.loads(prompt.split("\n", 1)[1]))
            self.assertNotIn(ID, prompt)
            self.assertNotIn("secret direction label", prompt)
            self.assertNotIn("secret unused term", prompt)
            self.assertNotIn("private-owner", prompt)
            self.assertIn("Paperscope's indexed arXiv feed", prompt)
            self.assertIn("If the recent count is zero", prompt)
            generated = result()
            generated[0]["sources"] = [{"id": "model-invented-id"}]
            generated[0]["recent_count"] = 999
            return generated

        store = FakeStore([{"id": ID, "updated_at": REVISION, "keywords": ["matching", "secret unused term"],
                            "name": "secret direction label", "user_id": "private-owner"}])
        papers = [paper("2612.00001", "Matching paper", "2026-12-10"),
                  paper("2612.00002", "Another area", "2026-12-11")]
        stats = await trends.update_analyses(store, papers, NOW, MODEL, PROVIDER, analyze)
        self.assertEqual(stats["published"], 2)
        self.assertEqual([entry["recent_count"] for entry in seen], [2, 1])
        public, private = store.calls
        self.assertEqual(public["p_scope_key"], "arxiv")
        self.assertIsNone(public["p_direction_id"])
        self.assertEqual(private["p_scope_key"], ID)
        self.assertEqual(private["p_direction_updated_at"], REVISION)
        self.assertEqual(private["p_window_end"], "2026-12-11")
        self.assertEqual(private["p_payload"]["recent_count"], 1)
        self.assertEqual(private["p_payload"]["sources"], [
            {"id": "2612.00001", "title": "Matching paper", "published": "2026-12-10"},
        ])

    async def test_skips_unchanged_same_day_evidence_and_retries_changed_inputs(self):
        calls = []

        async def analyze(prompt):
            calls.append(prompt)
            return result()

        first = FakeStore()
        papers = [paper("2612.00001", "A paper", "2026-12-10")]
        await trends.update_analyses(first, papers, NOW, MODEL, PROVIDER, analyze)
        previous = {"arxiv": {
            "model": MODEL, "window_end": "2026-12-11", "direction_updated_at": None,
            "evidence_revision": first.calls[0]["p_payload"]["evidence_revision"],
        }}
        again = FakeStore(rows=previous)
        stats = await trends.update_analyses(again, papers, NOW, MODEL, PROVIDER, analyze)
        self.assertEqual(stats["unchanged"], 1)
        self.assertEqual(len(calls), 1)
        self.assertFalse(again.calls)
        changed = [paper("2612.00001", "Corrected title", "2026-12-10")]
        stats = await trends.update_analyses(again, changed, NOW, MODEL, PROVIDER, analyze)
        self.assertEqual(stats["published"], 1)
        self.assertEqual(len(calls), 2)
        self.assertNotEqual(previous["arxiv"]["evidence_revision"],
                            again.calls[0]["p_payload"]["evidence_revision"])

    async def test_model_failure_preserves_previous_and_no_data_does_not_require_model(self):
        async def analyze(prompt):
            raise trends.LLMRunError("sensitive provider details")

        store = FakeStore([
            {"id": ID, "updated_at": REVISION, "keywords": ["unmatched"]},
            {"id": "another-direction", "updated_at": REVISION, "keywords": ["matching"]},
        ])
        stats = await trends.update_analyses(
            store, [paper("2612.00001", "Matching paper", "2026-12-10")], NOW, MODEL, PROVIDER, analyze,
        )
        self.assertEqual(stats["model_failures"], 2)
        self.assertEqual(stats["model_fatal"], 1)
        self.assertEqual(stats["no_data"], 1)
        self.assertEqual(len(store.calls), 1)
        self.assertEqual(store.calls[0]["p_scope_key"], ID)
        self.assertEqual(store.calls[0]["p_payload"]["status"], "no_data")
        self.assertNotIn("summary", store.calls[0]["p_payload"])

    async def test_identical_public_evidence_reuses_analysis_but_publishes_each_scope(self):
        calls = []

        async def analyze(prompt):
            calls.append(prompt)
            return result()

        store = FakeStore([{"id": ID, "updated_at": REVISION, "keywords": ["matching"]}])
        stats = await trends.update_analyses(
            store, [paper("2612.00001", "Matching paper", "2026-12-10")], NOW, MODEL, PROVIDER, analyze,
        )
        self.assertEqual(stats["published"], 2)
        self.assertEqual(len(calls), 1)
        self.assertEqual([row["p_scope_key"] for row in store.calls], ["arxiv", ID])

    async def test_invalid_model_output_is_never_published_and_stale_rpc_is_ignored(self):
        papers = [paper("2612.00001", "A paper", "2026-12-10")]
        store = FakeStore(saved=False)

        async def invalid(prompt):
            return [{"summary": {"zh": "中文"}, "findings": [{"zh": "中文", "en": "English"}]}]

        stats = await trends.update_analyses(store, papers, NOW, MODEL, PROVIDER, invalid)
        self.assertEqual(stats["model_failures"], 1)
        self.assertFalse(store.calls)

        async def valid(prompt):
            return result()

        stats = await trends.update_analyses(store, papers, NOW, MODEL, PROVIDER, valid)
        self.assertEqual(stats["superseded"], 1)
        self.assertEqual(stats["published"], 0)

    def test_store_reads_only_required_fields_paginates_and_sanitizes_rpc_error(self):
        client = Mock()
        select = client.table.return_value.select
        query = select.return_value.order.return_value.limit.return_value
        query.execute.return_value = SimpleNamespace(data=[{"scope_key": "arxiv"}])
        query.gt.return_value.execute.return_value = SimpleNamespace(data=[])
        store = trends.TrendStore(client)
        self.assertEqual(store.metadata(), {"arxiv": {"scope_key": "arxiv"}})
        self.assertIn("payload->>evidence_revision", select.call_args.args[0])
        query.gt.assert_called_once_with("scope_key", "arxiv")
        client.rpc.return_value.execute.side_effect = RuntimeError("private request details")
        with self.assertRaisesRegex(trends.TrendRunError, "^could not publish a trend to Supabase$"):
            store.publish({"p_scope_key": "arxiv"})
