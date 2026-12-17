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
    async def test_screening_keeps_glm_decisions_and_promotes_or_removes_previews(self):
        papers = [make_paper(f"2612.{i:05}", title, "2026-12-11") for i, title in enumerate([
            "Old positive", "Medical false positive", "Clinical AI", "Mammography", "Quantum physics",
        ])]
        first = Store()
        async def initial(prompt):
            return [{"index": row["index"], "match": row["title"] == "Old positive"}
                    for row in prompt_data(prompt)["papers"]]

        await memberships(first, papers[:2], initial)
        original = cached_row(first.membership_writes[-1])
        second = Store({DIRECTION["id"]: original})
        scores = [(papers[i].id, [score]) for i, score in [(2, .2), (3, .65), (4, .3)]]
        with patch.object(classifier.research_screening, "screen", return_value=scores) as screen:
            saved, _ = await memberships(second, papers, AsyncMock(), screening_cache="test", max_requests=0)
        self.assertEqual({p.id for p in screen.call_args.args[0]}, {p.id for p in papers[2:]})
        self.assertEqual(second.membership_writes[0]["p_payload"]["preliminary_ids"], [papers[2].id])
        preview = saved[DIRECTION["id"]]
        self.assertEqual(preview["preliminary_ids"], [papers[2].id, papers[3].id])
        self.assertEqual(preview["total"], 3)
        self.assertFalse(preview["window_complete"])
        cached = cached_row(second.membership_writes[-1])
        for pid, value in original["decisions"].items():
            self.assertEqual(cached["decisions"][pid], value)

        async def review(prompt):
            rows = prompt_data(prompt)["papers"]
            self.assertEqual({r["title"] for r in rows}, {"Clinical AI", "Mammography"})
            return [{"index": r["index"], "match": r["title"] == "Mammography"} for r in rows]

        with patch.object(classifier.research_screening, "screen") as screen:
            saved, _ = await memberships(Store({DIRECTION["id"]: cached}), papers, review, screening_cache="test")
            screen.assert_not_called()
        final = saved[DIRECTION["id"]]
        self.assertEqual(final["paper_ids"], [papers[0].id, papers[3].id])
        self.assertEqual(final["preliminary_ids"], [])
        self.assertTrue(final["window_complete"])

    async def test_historical_keyword_hits_reopen_vector_exclusions_but_respect_glm(self):
        papers = [make_paper(f"2301.{i:05}", "Biomedical imaging", "2023-01-02") for i in range(4)]
        decisions = {p.id: sign + classifier.paper_fingerprint(p) for p, sign in zip(papers, "nu-+")}
        cached = {"model_key": MODEL_KEY, "direction_updated_at": DIRECTION["updated_at"],
                  "decisions": decisions}
        store = Store({DIRECTION["id"]: cached})
        saved, _ = await memberships(store, papers, AsyncMock(), screening_cache="test", max_requests=0)
        self.assertEqual(saved[DIRECTION["id"]]["preliminary_ids"], [p.id for p in papers[:2]])
        self.assertEqual(saved[DIRECTION["id"]]["paper_ids"], [papers[i].id for i in (0, 1, 3)])
        self.assertEqual(saved[DIRECTION["id"]]["fresh_classified"], 2)

    async def test_unstarted_rate_limited_batch_stays_pending(self):
        papers = [make_paper(f"2612.{i:05}", "Sample", "2026-12-11") for i in range(2)]
        classify = AsyncMock(return_value=[{"index": 1, "match": True}])
        with patch.object(classifier, "BATCH_SIZE", 1):
            _, stats = await memberships(Store(), papers, classify, request_interval=60, time_budget=1)
        self.assertEqual((stats["requests"], stats["failed_batches"], stats["pending"]), (1, 0, 1))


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
        with self.assertRaisesRegex(LLMRunError, "^direction classification HTTP 401$"):
            await classifier.request_classification(client, "test-model", "private prompt")
        self.assertEqual(complete.await_count, 2)

    async def test_official_glm_flash_requests_skip_reasoning_for_batch_classification(self):
        completion = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(
            content='[{"index":1,"match":true}]',
        ))])
        complete = AsyncMock(return_value=completion)
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=complete)),
                                 base_url="https://open.bigmodel.cn/api/paas/v4/")
        self.assertEqual(await classifier.request_classification(client, "glm-4.7-flash", "example"),
                         [{"index": 1, "match": True}])
        self.assertEqual(complete.call_args.kwargs["extra_body"], {"thinking": {"type": "disabled"}})
        client.base_url = "https://custom.example/api"
        await classifier.request_classification(client, "glm-4.7-flash", "example")
        self.assertNotIn("extra_body", complete.call_args.kwargs)

    async def test_rate_limit_retries_same_batch_without_losing_progress(self):
        paper = make_paper("2612.00001", "Recent match", "2026-12-12")
        classify = AsyncMock(side_effect=[classifier.ClassificationRequestError("http_429", 40),
                                          [{"index": 1, "match": True}]])
        with patch.object(classifier.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            saved, stats = await memberships(Store(), [paper], classify, max_requests=2)
        sleep.assert_awaited_once_with(40)
        self.assertEqual(classify.await_args_list[0], classify.await_args_list[1])
        self.assertEqual(stats["requests"], 2)
        self.assertEqual(stats["provider_http_429"], 1)
        self.assertEqual(stats["failed_batches"], 0)
        self.assertTrue(saved[DIRECTION["id"]]["priority_complete"])

    async def test_provider_pacing_separates_requests_and_recovers_from_a_server_error(self):
        papers = [make_paper(f"2612.0000{i}", f"Recent match {i}", "2026-12-12") for i in (1, 2)]
        success = [{"index": 1, "match": True}]
        classify = AsyncMock(side_effect=[classifier.ClassificationRequestError("http_500"), success, success])
        with patch.object(classifier, "BATCH_SIZE", 1), patch.object(classifier.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            saved, stats = await memberships(Store(), papers, classify, max_requests=3,
                                             concurrency=1, request_interval=15)
        delays = [call.args[0] for call in sleep.await_args_list]
        self.assertEqual(delays[0], 10)
        self.assertTrue(any(delay > 14 for delay in delays[1:]))
        self.assertEqual(stats["classified"], 2)
        self.assertEqual(stats["provider_http_500"], 1)
        self.assertEqual(stats["failed_batches"], 0)
        self.assertTrue(saved[DIRECTION["id"]]["priority_complete"])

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
            next_store = Store({DIRECTION["id"]: cached_row(store.membership_writes[-1])})
            seen.clear()
            finished, stats = await memberships(next_store, papers, classify, max_requests=1)
            self.assertEqual(seen, [older.title])
            self.assertEqual(stats["reused"], 3)
            self.assertEqual(finished[DIRECTION["id"]]["classified"], 4)
            self.assertEqual(finished[DIRECTION["id"]]["window_revision"], first["window_revision"])

    async def test_prioritizes_both_directions_and_publishes_before_backfill(self):
        second = {**DIRECTION, "id": "00000000-0000-4000-8000-000000000002", "name": "Other direction"}
        today = make_paper("2612.00003", "Today", "2026-12-12")
        edge = make_paper("2612.00002", "Seven dates ago", "2026-12-05")
        rest = make_paper("2612.00001", "Eight dates ago", "2026-12-04")
        history = make_paper("2608.00001", "Old paper", "2026-08-12")
        call_titles = []
        store = Store()

        async def classify(prompt):
            data = prompt_data(prompt)
            titles = [item["title"] for item in data["papers"]]
            call_titles.append(titles)
            if rest.title in titles:
                self.assertEqual(len(store.membership_writes), 2)
                for write in store.membership_writes:
                    snapshot = write["p_payload"]
                    self.assertEqual(snapshot["priority_start"], "2026-12-05")
                    self.assertEqual(snapshot["priority_total"], 2)
                    self.assertEqual(snapshot["priority_classified"], 2)
                    self.assertTrue(snapshot["priority_complete"])
                    self.assertFalse(snapshot["window_complete"])
            return [{"index": item["index"], "match": True} for item in data["papers"]]

        with patch.object(classifier, "BATCH_SIZE", 2), patch.object(classifier, "CONCURRENCY", 2):
            saved, stats = await classifier.update_memberships(
                store, [DIRECTION, second], [history, rest, edge, today], WINDOW, NOW, MODEL_KEY, classify,
                store_error=trends.TrendRunError,
            )
        self.assertEqual(call_titles, [[today.title, edge.title]] * 2 + [[rest.title]] * 2 + [[history.title]] * 2)
        self.assertEqual(stats["published"], 2)
        self.assertEqual(stats["checkpoints"], 4)
        self.assertEqual(stats["complete_priority_windows"], 2)
        for direction in (DIRECTION, second):
            self.assertEqual(saved[direction["id"]]["classified"], 4)
            writes = [write for write in store.membership_writes if write["p_direction_id"] == direction["id"]]
            timestamps = [datetime.fromisoformat(write["p_generated_at"]) for write in writes]
            self.assertTrue(all(before < after for before, after in zip(timestamps, timestamps[1:])))
            self.assertEqual([write["p_payload"]["classified"] for write in writes], [2, 3, 4])
            self.assertEqual([len(write["p_decisions"]) for write in writes], [2, 3, 4])

    async def test_release_can_limit_requests_to_newest_papers_and_keep_cached_history(self):
        old = make_paper("2608.00001", "Already classified", "2026-08-12")
        backlog = make_paper("2612.00001", "Older backlog", "2026-12-01")
        newest = make_paper("2612.00002", "New priority", "2026-12-12")
        cached = Store()
        await memberships(cached, [old], AsyncMock(return_value=[{"index": 1, "match": True}]))
        store = Store({DIRECTION["id"]: cached_row(cached.membership_writes[-1])})
        classify = AsyncMock(return_value=[{"index": 1, "match": True}])
        saved, stats = await memberships(store, [old, backlog, newest], classify, priority_only=True)
        self.assertEqual(stats["requests"], 1)
        self.assertEqual(prompt_data(classify.call_args.args[0])["papers"][0]["title"], newest.title)
        payload = saved[DIRECTION["id"]]
        self.assertEqual(payload["paper_ids"], [old.id, newest.id])
        self.assertEqual(payload["corpus_total"], 3)
        self.assertTrue(payload["priority_complete"])
        self.assertFalse(payload["window_complete"])

    async def test_periodic_history_checkpoint_is_available_before_last_batch_and_skips_idle_writes(self):
        papers = [make_paper(f"2608.0000{i}", f"Old paper {i}", "2026-08-12") for i in range(1, 4)]
        store = Store()

        async def classify(prompt):
            if prompt_data(prompt)["papers"][0]["title"] == "Old paper 1":
                self.assertEqual(len(store.membership_writes), 1)
                self.assertEqual(store.membership_writes[0]["p_payload"]["classified"], 2)
            return [{"index": 1, "match": True}]

        with (patch.object(classifier, "BATCH_SIZE", 1), patch.object(classifier, "CONCURRENCY", 1),
              patch.object(classifier, "CHECKPOINT_BATCHES", 2)):
            saved, stats = await memberships(store, papers, classify)
        self.assertEqual(stats["checkpoints"], 1)
        self.assertEqual(saved[DIRECTION["id"]]["classified"], 3)
        idle = Store({DIRECTION["id"]: cached_row(store.membership_writes[-1])})
        never = AsyncMock()
        confirmed, stats = await memberships(idle, papers, never)
        never.assert_not_awaited()
        self.assertEqual(stats["unchanged"], 1)
        self.assertEqual(confirmed, saved)
        self.assertFalse(idle.membership_writes)

    async def test_time_checkpoint_flushes_even_before_batch_threshold(self):
        later = make_paper("2608.00002", "First historical batch", "2026-08-12")
        earlier = make_paper("2608.00001", "Second historical batch", "2026-08-11")
        store = Store()

        async def classify(prompt):
            if prompt_data(prompt)["papers"][0]["title"] == earlier.title:
                self.assertEqual(store.membership_writes[0]["p_payload"]["classified"], 1)
            return [{"index": 1, "match": True}]

        with (patch.object(classifier, "BATCH_SIZE", 1), patch.object(classifier, "CONCURRENCY", 1),
              patch.object(classifier, "CHECKPOINT_SECONDS", 0)):
            saved, stats = await memberships(store, [later, earlier], classify)
        self.assertEqual(stats["checkpoints"], 2)
        self.assertEqual(stats["published"], 1)
        self.assertEqual(saved[DIRECTION["id"]]["classified"], 2)

    async def test_failed_checkpoint_is_retried_and_superseded_direction_stops(self):
        near = make_paper("2612.00001", "Latest paper", "2026-12-11")
        history = make_paper("2608.00001", "Old paper", "2026-08-12")
        seen = []

        async def classify(prompt):
            seen.append(prompt_data(prompt)["papers"][0]["title"])
            return [{"index": 1, "match": True}]

        class FirstWriteFailure(Store):
            def publish_membership(self, params):
                super().publish_membership(params)
                if len(self.membership_writes) == 1:
                    raise trends.TrendRunError("simulated temporary failure")
                return True

        store = FirstWriteFailure()
        saved, stats = await memberships(store, [near, history], classify)
        self.assertEqual(stats["store_failures"], 1)
        self.assertEqual(stats["published"], 1)
        self.assertEqual(saved[DIRECTION["id"]]["classified"], 2)
        self.assertEqual([write["p_payload"]["classified"] for write in store.membership_writes], [1, 1, 2])
        stale = Store(succeeds=False)
        seen.clear()
        saved, stats = await memberships(stale, [near, history], classify)
        self.assertEqual(seen, [near.title])
        self.assertEqual(stats["superseded"], 1)
        self.assertFalse(saved)
        self.assertEqual(len(stale.membership_writes), 1)

    async def test_last_confirmed_partial_is_not_returned_as_final_on_a_write_error(self):
        near = make_paper("2612.00001", "Latest paper", "2026-12-11")
        rest = make_paper("2611.00001", "Older in window", "2026-11-11")

        class LastWriteFailure(Store):
            def publish_membership(self, params):
                super().publish_membership(params)
                if params["p_payload"]["classified"] == 2:
                    raise trends.TrendRunError("simulated loss of database connectivity")
                return True

        store = LastWriteFailure()
        classify = AsyncMock(return_value=[{"index": 1, "match": True}])
        saved, stats = await memberships(store, [near, rest], classify, max_requests=2)
        self.assertEqual(stats["published"], 1)
        self.assertEqual(stats["store_failures"], 1)
        self.assertEqual(stats["checkpoints"], 1)
        self.assertFalse(saved)

    def test_restore_keeps_changed_content_only_for_current_revision_and_model(self):
        paper = make_paper("2612.00001", "A paper", "2026-12-11")
        changed = make_paper(paper.id, paper.title, "2026-12-11", "A revised abstract")
        decision = "+" + classifier.paper_fingerprint(paper)
        removed_id = "2612.00002"
        malformed_id = "2612.00003"
        existing = {"model_key": MODEL_KEY, "direction_updated_at": DIRECTION["updated_at"],
                    "decisions": {paper.id: decision, removed_id: decision, malformed_id: "+invalid"}}
        unchanged = {paper.id: classifier.paper_fingerprint(paper), malformed_id: classifier.paper_fingerprint(paper)}
        self.assertEqual(classifier.restore_decisions(existing, DIRECTION, MODEL_KEY, unchanged),
                         ({paper.id: decision}, {paper.id}))
        self.assertEqual(classifier.restore_decisions(
            existing, DIRECTION, MODEL_KEY, {paper.id: classifier.paper_fingerprint(changed)},
        ), ({paper.id: decision}, set()))
        self.assertEqual(classifier.restore_decisions(
            existing, DIRECTION, "changed-model", {paper.id: classifier.paper_fingerprint(paper)},
        ), ({}, set()))
        self.assertEqual(classifier.restore_decisions(
            existing, {**DIRECTION, "updated_at": "2026-12-11T00:00:00.123457+00:00"},
            MODEL_KEY, {paper.id: classifier.paper_fingerprint(paper)},
        ), ({}, set()))

    async def test_provider_failure_preserves_visible_matches_and_defers_trend_until_refresh(self):
        today = make_paper("2612.00003", "Relevant today", "2026-12-12")
        window_paper = make_paper("2612.00002", "Relevant yesterday", "2026-12-11")
        unchanged_negative = make_paper("2612.00001", "Unrelated", "2026-12-10")
        original = Store()
        await memberships(original, [today, window_paper, unchanged_negative], AsyncMock(return_value=[
            {"index": 1, "match": True}, {"index": 2, "match": True}, {"index": 3, "match": False},
        ]))
        previous = cached_row(original.membership_writes[-1])
        revised_today = make_paper(today.id, today.title, "2026-12-12", "Updated abstract")
        revised_window = make_paper(window_paper.id, window_paper.title, "2026-12-11", "Corrected study scope")
        papers = [revised_today, revised_window, unchanged_negative]

        outage = Store({DIRECTION["id"]: previous})
        failed = AsyncMock(side_effect=classifier.ClassificationRequestError("http_429"))
        saved, stats = await memberships(outage, papers, failed, max_requests=1)
        snapshot = saved[DIRECTION["id"]]
        self.assertEqual(snapshot["paper_ids"], [window_paper.id, today.id])
        self.assertEqual((snapshot["total"], snapshot["classified"], snapshot["fresh_classified"]), (2, 3, 1))
        self.assertEqual(snapshot["refreshing"], 2)
        self.assertEqual(snapshot["priority_classified"], 1)
        self.assertEqual(snapshot["priority_total"], 3)
        self.assertFalse(snapshot["priority_complete"])
        self.assertFalse(snapshot["window_complete"])
        self.assertIsNone(snapshot["window_revision"])
        self.assertIsNone(snapshot["today_count"])
        self.assertEqual(stats["reused"], 1)
        self.assertEqual(stats["pending"], 2)
        self.assertEqual(stats["refreshing"], 2)
        self.assertEqual(outage.membership_writes[-1]["p_decisions"], previous["decisions"])
        failed.assert_awaited_once()
        self.assertEqual([item["title"] for item in prompt_data(failed.call_args.args[0])["papers"]],
                         [today.title, window_paper.title])

        analyze = AsyncMock()
        report_stats = await trends.update_analyses(
            outage, papers, NOW, "model", "base", analyze,
            directions=[DIRECTION], memberships=saved, include_public=False,
        )
        self.assertEqual(report_stats["waiting_membership"], 1)
        analyze.assert_not_awaited()
        self.assertFalse(outage.trend_writes)

        recovered = Store({DIRECTION["id"]: cached_row(outage.membership_writes[-1])})
        corrected = AsyncMock(return_value=[{"index": 1, "match": True}, {"index": 2, "match": False}])
        saved, stats = await memberships(recovered, papers, corrected)
        refreshed = saved[DIRECTION["id"]]
        self.assertEqual(refreshed["paper_ids"], [today.id])
        self.assertEqual(refreshed["classified"], 3)
        self.assertEqual(refreshed["fresh_classified"], 3)
        self.assertEqual(refreshed["refreshing"], 0)
        self.assertEqual(refreshed["today_count"], 1)
        self.assertTrue(refreshed["priority_complete"])
        self.assertTrue(refreshed["window_complete"])
        self.assertIsNotNone(refreshed["window_revision"])
        self.assertEqual(stats["pending"], 0)
        self.assertEqual(recovered.membership_writes[-1]["p_decisions"][window_paper.id],
                         "-" + classifier.paper_fingerprint(revised_window))

        idle = Store({DIRECTION["id"]: cached_row(recovered.membership_writes[-1])})
        never = AsyncMock()
        confirmed, stats = await memberships(idle, papers, never)
        never.assert_not_awaited()
        self.assertEqual(stats["reused"], 3)
        self.assertEqual(confirmed, saved)
        self.assertFalse(idle.membership_writes)

    async def test_changed_direction_or_model_never_reuses_previous_matches_on_failure(self):
        paper = make_paper("2612.00001", "Old result", "2026-12-11")
        original = Store()
        await memberships(original, [paper], AsyncMock(return_value=[{"index": 1, "match": True}]))
        previous = cached_row(original.membership_writes[-1])
        changed = {**DIRECTION, "name": "A new topic", "keywords": ["different"],
                   "updated_at": "2026-12-11T00:00:00.123457+00:00"}
        for row, direction in ((previous, changed), ({**previous, "model_key": "other"}, DIRECTION)):
            with self.subTest(direction=direction["name"], model_key=row["model_key"]):
                store = Store({DIRECTION["id"]: row})
                saved, stats = await memberships(store, [paper], AsyncMock(return_value=[]), direction=direction)
                result = saved[DIRECTION["id"]]
                self.assertEqual(result["paper_ids"], [])
                self.assertEqual(result["classified"], 0)
                self.assertEqual(result["refreshing"], 0)
                self.assertEqual(stats["pending"], 1)
                self.assertFalse(result["window_complete"])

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
        }, TODAY, WINDOW, fresh_ids={relevant.id, literal_only.id})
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
