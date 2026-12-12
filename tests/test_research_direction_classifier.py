import asyncio
import json
import unittest
from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from cleaning.llm_runtime import BatchResponseError, LLMRunError
from scripts import classify_research_directions as classifier
from scripts import update_research_trends as trends


NOW = datetime(2026, 12, 12, 12, 25, tzinfo=timezone.utc)
WINDOW = trends.Window.last_completed(NOW)
TODAY = date(2026, 12, 12)
DIRECTION = {
    "id": "00000000-0000-4000-8000-000000000001",
    "semantic_enabled": True,
    "updated_at": "2026-12-11T00:00:00.123456+00:00",
    "name": "Medical",
    "keywords": ["clinical AI"],
    "user_id": "never-forward-this-account",
}
MODEL_KEY = classifier.model_key("https://test.example/api", "glm-4.7-flash")


def make_paper(paper_id, title, day, abstract=""):
    return trends.Paper.from_feed(paper_id, {"title": title, "abstract": abstract}, date.fromisoformat(day))


def prompt_data(prompt):
    return json.loads(prompt.split("\n", 1)[1])


def cached_row(params):
    fields = ("direction_id", "direction_updated_at", "model_key", "payload", "decisions")
    return {field: params["p_" + field] for field in fields}


class Store:
    def __init__(self, cached=None, succeeds=True):
        self.cached = cached or {}
        self.membership_writes = []
        self.trend_writes = []
        self.succeeds = succeeds

    def metadata(self):
        return {}

    def membership(self, direction_id):
        return self.cached.get(direction_id)

    def publish_membership(self, params):
        self.membership_writes.append(params)
        return self.succeeds

    def publish(self, params):
        self.trend_writes.append(params)
        return True


async def memberships(store, papers, classify, *, direction=DIRECTION, **limits):
    return await classifier.update_memberships(
        store, [direction], papers, WINDOW, NOW, MODEL_KEY, classify,
        store_error=trends.TrendRunError, **limits,
    )


class DirectionClassifierTest(unittest.IsolatedAsyncioTestCase):
    async def test_model_uses_numbered_public_papers_with_optional_hints_and_no_ids(self):
        eligible = make_paper("2612.00001", "Learning to segment gliomas", "2026-12-10",
                              "We benchmark tumor boundaries in preoperative scans.")
        incidental = make_paper("2612.00002", "A storage system", "2026-12-11",
                                "Clinical AI is a potential future application.")

        async def classify(prompt):
            self.assertNotIn(DIRECTION["id"], prompt)
            self.assertNotIn(DIRECTION["user_id"], prompt)
            self.assertNotIn(eligible.id, prompt)
            self.assertIn("never required matching terms", prompt)
            data = prompt_data(prompt)
            self.assertEqual(data["topic"], "Medical")
            self.assertEqual(data["hints"], [])
            self.assertEqual([paper["title"] for paper in data["papers"]], [incidental.title, eligible.title])
            return [{"index": 2, "match": True}, {"index": 1, "match": False}]

        store = Store()
        saved, stats = await memberships(store, [eligible, incidental], classify,
                                         direction={**DIRECTION, "keywords": []})
        payload = saved[DIRECTION["id"]]
        self.assertEqual(payload["paper_ids"], [eligible.id])
        self.assertEqual(payload["classified"], 2)
        self.assertEqual(payload["today_total"], 0)
        self.assertEqual(payload["today_count"], 0)
        self.assertTrue(payload["window_complete"])
        self.assertEqual(stats["requests"], 1)
        cache = store.membership_writes[0]["p_decisions"]
        self.assertEqual(cache[eligible.id][0], "+")
        self.assertEqual(cache[incidental.id][0], "-")

    def test_rejects_missing_duplicate_and_non_boolean_rows(self):
        for response in (
            [{"index": 1, "match": "true"}],
            [{"index": 1, "match": 1}],
            [{"index": True, "match": True}],
            [{"index": 0, "match": False}],
            [{"index": 1, "match": True, "other": "ignored"}],
        ):
            with self.subTest(response=response), self.assertRaises(BatchResponseError):
                classifier.validate_decisions(response, 1)
        with self.assertRaises(BatchResponseError):
            classifier.validate_decisions([{"index": 1, "match": True}, {"index": 1, "match": False}], 2)

    async def test_request_makes_only_one_provider_call_and_sanitizes_failure(self):
        complete = AsyncMock()
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=complete)))
        failure = RuntimeError("provider echoed the private prompt")
        failure.status_code = 429
        complete.side_effect = failure
        with self.assertRaisesRegex(BatchResponseError, "^direction classification model request failed$"):
            await classifier.request_classification(client, "test-model", "private prompt")
        complete.assert_awaited_once()
        failure.status_code = 401
        with self.assertRaisesRegex(LLMRunError, "^direction classification model or authentication error$"):
            await classifier.request_classification(client, "test-model", "private prompt")
        self.assertEqual(complete.await_count, 2)

    async def test_priority_cache_reuse_coverage_and_stable_window_revision(self):
        older = make_paper("2608.00001", "Old paper", "2026-08-12")
        previous = make_paper("2610.00001", "Previous paper", "2026-10-15")
        recent = make_paper("2612.00001", "Recent paper", "2026-12-10")
        today = make_paper("2612.00002", "New paper", "2026-12-12")
        papers = [older, previous, recent, today]
        seen = []

        async def classify(prompt):
            sample = prompt_data(prompt)["papers"][0]
            seen.append(sample["title"])
            return [{"index": 1, "match": sample["title"] != "Previous paper"}]

        store = Store()
        with patch.object(classifier, "BATCH_SIZE", 1), patch.object(classifier, "CONCURRENCY", 1):
            saved, stats = await memberships(store, papers, classify, max_requests=3)
            self.assertEqual(seen, [today.title, recent.title, previous.title])
            self.assertEqual(stats["pending"], 1)
            first = saved[DIRECTION["id"]]
            self.assertTrue(first["window_complete"])
            self.assertEqual(first["today_count"], 1)
            self.assertEqual(first["today_total"], 1)
            self.assertEqual(first["recent7"], 2)
            self.assertEqual(first["recent30"], 2)
            self.assertEqual(first["years"], [{"year": 2026, "count": 2}])
            self.assertEqual(first["window_end"], "2026-12-11")
            next_store = Store({DIRECTION["id"]: cached_row(store.membership_writes[0])})
            seen.clear()
            finished, stats = await memberships(next_store, papers, classify, max_requests=1)
            self.assertEqual(seen, [older.title])
            self.assertEqual(stats["reused"], 3)
            self.assertEqual(finished[DIRECTION["id"]]["classified"], 4)
            self.assertEqual(finished[DIRECTION["id"]]["window_revision"], first["window_revision"])

    async def test_changed_content_and_model_invalidates_old_decision(self):
        paper = make_paper("2612.00001", "A paper", "2026-12-11")
        changed = make_paper(paper.id, paper.title, "2026-12-11", "A revised abstract")
        decision = "+" + classifier.paper_fingerprint(paper)
        existing = {"model_key": MODEL_KEY, "direction_updated_at": DIRECTION["updated_at"],
                    "decisions": {paper.id: decision}}
        self.assertEqual(classifier.reusable_decisions(
            existing, DIRECTION, MODEL_KEY, {paper.id: classifier.paper_fingerprint(paper)},
        ), {paper.id: decision})
        self.assertEqual(classifier.reusable_decisions(
            existing, DIRECTION, MODEL_KEY, {paper.id: classifier.paper_fingerprint(changed)},
        ), {})
        self.assertEqual(classifier.reusable_decisions(
            existing, DIRECTION, "changed-model", {paper.id: classifier.paper_fingerprint(paper)},
        ), {})
        self.assertEqual(classifier.reusable_decisions(
            existing, {**DIRECTION, "updated_at": "2026-12-11T00:00:00.123457+00:00"},
            MODEL_KEY, {paper.id: classifier.paper_fingerprint(paper)},
        ), {})

    async def test_failed_batch_remains_pending_and_success_survives(self):
        today = make_paper("2612.00002", "Today's unavailable paper", "2026-12-12")
        recent = make_paper("2612.00001", "Recent relevant paper", "2026-12-11")

        async def classify(prompt):
            one = prompt_data(prompt)["papers"][0]
            return [] if one["title"] == today.title else [{"index": 1, "match": True}]

        store = Store()
        with patch.object(classifier, "BATCH_SIZE", 1), patch.object(classifier, "CONCURRENCY", 1):
            saved, stats = await memberships(store, [today, recent], classify)
        payload = saved[DIRECTION["id"]]
        self.assertEqual(payload["paper_ids"], [recent.id])
        self.assertEqual(payload["today_total"], 1)
        self.assertIsNone(payload["today_count"])
        self.assertEqual(stats["failed_batches"], 1)
        self.assertEqual(stats["pending"], 1)
        self.assertNotIn(today.id, store.membership_writes[0]["p_decisions"])

    async def test_wall_clock_limit_persists_pending_and_superseded_snapshot_stays_unavailable(self):
        both_periods = [make_paper("2612.00001", "A recent paper", "2026-12-11")]
        store = Store(succeeds=False)
        never = AsyncMock()
        saved, stats = await memberships(store, both_periods, never, time_budget=0)
        never.assert_not_awaited()
        self.assertEqual(stats["superseded"], 1)
        self.assertFalse(saved)
        pending = store.membership_writes[0]["p_payload"]
        self.assertFalse(pending["window_complete"])
        self.assertIsNone(pending["window_revision"])

        async def slow(prompt):
            await asyncio.sleep(5)

        store = Store()
        saved, stats = await memberships(store, both_periods, slow, time_budget=0.025)
        self.assertEqual(stats["failed_batches"], 1)
        self.assertFalse(saved[DIRECTION["id"]]["window_complete"])

    async def test_semantic_trend_uses_membership_and_waits_for_completed_windows(self):
        relevant = make_paper("2612.00001", "Segmenting CT scans", "2026-12-11")
        literal_only = make_paper("2612.00002", "Clinical AI as future work", "2026-12-10")
        papers = [literal_only, relevant]
        store = Store()
        complete = classifier.membership_payload(papers, {
            relevant.id: "+accepted", literal_only.id: "-rejected",
        }, TODAY, WINDOW)
        analyze = AsyncMock(return_value=[{"summary": {"zh": "中文", "en": "English"},
                                          "findings": [{"zh": "结果", "en": "Finding"}]}])
        arguments = dict(directions=[DIRECTION], include_public=False)
        for pending in (None, {DIRECTION["id"]: {**complete, "window_complete": False}},
                        {DIRECTION["id"]: {**complete, "window_end": "2026-12-10"}}):
            result = await trends.update_analyses(store, papers, NOW, "model", "base", analyze,
                                                  memberships=pending, **arguments)
            self.assertEqual(result["waiting_membership"], 1)
        analyze.assert_not_awaited()
        self.assertFalse(store.trend_writes)
        result = await trends.update_analyses(store, papers, NOW, "model", "base", analyze,
                                              memberships={DIRECTION["id"]: complete}, **arguments)
        self.assertEqual(result["published"], 1)
        payload = store.trend_writes[0]["p_payload"]
        self.assertEqual(payload["window_revision"], complete["window_revision"])
        self.assertEqual(payload["recent_count"], 1)
        self.assertEqual([item["id"] for item in payload["sources"]], [relevant.id])
