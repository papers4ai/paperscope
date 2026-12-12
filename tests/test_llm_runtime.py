import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from cleaning import llm_classify, llm_runtime, llm_summarize


class MockHTTPError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status_code = status


class LLMRuntimeTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.classification_cache = Path(directory) / "classification.json"
        self.summary_cache = Path(directory) / "summary.json"
        self.enterContext(patch.dict(os.environ, {
            "LLM_API_KEYS": "synthetic-key",
            "LLM_BASE_URL": "https://provider.example/api",
            "LLM_MODEL": "glm-4.7-flash",
            "LLM_CACHE_FILE": str(self.classification_cache),
            "LLM_CACHE_FILE_SUM": str(self.summary_cache),
        }, clear=True))
        self.calls = []
        self.responses = []

        async def create(**kwargs):
            self.calls.append(kwargs)
            result = self.responses.pop(0)
            if isinstance(result, Exception):
                raise result
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(result)))],
            )

        endpoint = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        self.enterContext(patch.dict(sys.modules, {
            "openai": SimpleNamespace(AsyncOpenAI=lambda **kwargs: endpoint),
        }))
        self.enterContext(patch.object(llm_runtime, "tqdm", None))
        self.logs = self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def paper(self, **kwargs):
        return {"id": "arxiv:example", "title": "Example Paper", "abstract": "Sample text", **kwargs}

    def classification(self, topic="new subject"):
        return [{"index": 1, "domains": ["world_model"], "topics": [topic], "type": "Method"}]

    def bilingual(self):
        return {
            "summary_zh": "Chinese text", "summary_en": "English text",
            "insights": ["Chinese finding"], "insights_en": ["English finding"],
        }

    async def test_cache_is_scoped_to_provider_model_and_prompt(self):
        self.classification_cache.write_text(json.dumps({
            "arxiv:example": {"domains": ["medical_ai"], "topics": ["legacy"], "type": "Survey"},
        }))
        self.responses.append(self.classification("first model"))
        paper = self.paper()
        await llm_classify.classify_papers_with_llm_async([paper])
        self.assertEqual(paper["_topics"], ["first model"])
        self.assertEqual(self.calls[-1]["model"], "glm-4.7-flash")

        cached = self.paper()
        await llm_classify.classify_papers_with_llm_async([cached])
        self.assertEqual(cached["_topics"], ["first model"])
        self.assertEqual(len(self.calls), 1)

        os.environ["LLM_MODEL"] = "another-model"
        self.responses.append(self.classification("second model"))
        await llm_classify.classify_papers_with_llm_async([self.paper()])

        os.environ["LLM_BASE_URL"] = "https://provider.example/different-api"
        self.responses.append(self.classification("different endpoint"))
        await llm_classify.classify_papers_with_llm_async([self.paper()])

        self.responses.append(self.classification("different prompt"))
        with patch.object(llm_classify, "PROMPT_VERSION", "test-v2"):
            changed = self.paper()
            await llm_classify.classify_papers_with_llm_async([changed])

        self.assertEqual(changed["_topics"], ["different prompt"])
        self.assertEqual(len(self.calls), 4)
        self.assertIn("cache_hits=1", self.logs.getvalue())

    async def test_preexisting_field_is_preserved_without_api_call(self):
        paper = self.paper(_topics=["published"], _domains=["medical_ai"], type="Survey")
        await llm_classify.classify_papers_with_llm_async([paper])
        self.assertEqual(paper["_topics"], ["published"])
        self.assertEqual(paper["_domains"], ["medical_ai"])
        self.assertEqual(self.calls, [])
        self.assertIn("preexisting=1", self.logs.getvalue())

    async def test_model_error_is_fatal_without_credentials_in_error(self):
        self.responses.append(MockHTTPError(404, "URL and secret: synthetic-key"))
        with self.assertRaisesRegex(llm_runtime.LLMRunError, "model or endpoint not found"):
            await llm_classify.classify_papers_with_llm_async([self.paper()])
        self.assertNotIn("synthetic-key", self.logs.getvalue())
        self.assertIn("attempted=1 success=0", self.logs.getvalue())
        self.assertIn("failures=1", self.logs.getvalue())

    async def test_auth_error_has_explicit_message(self):
        self.responses.append(MockHTTPError(401, "synthetic-key"))
        with self.assertRaisesRegex(llm_runtime.LLMRunError, "authentication or permission"):
            await llm_summarize.summarize_papers_async([self.paper()])
        self.assertEqual(len(self.calls), 1)

    async def test_zero_valid_classifications_fails_for_bad_response_shape(self):
        self.responses.append({"unexpected": True})
        with self.assertRaisesRegex(llm_runtime.LLMRunError, "no valid classifications"):
            await llm_classify.classify_papers_with_llm_async([self.paper()])
        self.assertFalse(self.classification_cache.exists())

    async def test_transient_http_error_retries_without_reporting_failure(self):
        self.responses.extend([MockHTTPError(503, "synthetic-key"), self.classification()])
        with patch.object(llm_runtime.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            await llm_classify.classify_papers_with_llm_async([self.paper()])
        sleep.assert_awaited_once()
        self.assertEqual(len(self.calls), 2)
        self.assertIn("attempted=1 success=1", self.logs.getvalue())
        self.assertIn("failures=0", self.logs.getvalue())

    async def test_summary_retries_incomplete_languages_and_keeps_published_value(self):
        self.responses.extend([
            [{"index": 1, "summary_zh": "New Chinese text", "insights_zh": ["Chinese finding"]}],
            [{"index": 1, "summary_en": "New English text", "insights_en": ["English finding"]}],
        ])
        paper = self.paper(summary_zh="Published Chinese text")
        await llm_summarize.summarize_papers_async([paper])
        self.assertEqual(paper["summary_zh"], "Published Chinese text")
        self.assertEqual(paper["summary_en"], "New English text")
        self.assertTrue(llm_summarize.summary_is_complete(paper))
        self.assertIn("retried=1 incomplete=0", self.logs.getvalue())
        entry = json.loads(self.summary_cache.read_text())["entries"]["arxiv:example"]
        self.assertEqual(entry["summary_zh"], "New Chinese text")

    async def test_force_cannot_reuse_old_cache_after_failed_attempts(self):
        self.responses.append([{"index": 1, **self.bilingual()}])
        await llm_summarize.summarize_papers_async([self.paper()])
        old_cache = self.summary_cache.read_text()

        os.environ["LLM_SUMMARY_FORCE"] = "1"
        self.responses.extend([[{"index": 1, "summary_zh": "Only Chinese text"}], []])
        paper = self.paper()
        with self.assertRaisesRegex(llm_runtime.LLMRunError, "no complete bilingual results"):
            await llm_summarize.summarize_papers_async([paper])
        self.assertNotIn("summary_zh", paper)
        self.assertEqual(self.summary_cache.read_text(), old_cache)
        self.assertIn("retried=1 incomplete=1", self.logs.getvalue())

    async def test_partial_summary_run_publishes_only_the_complete_paper(self):
        self.responses.extend([
            [{"index": 1, **self.bilingual()}, {"index": 2, "summary_zh": "Only Chinese text"}],
            [],
        ])
        complete = self.paper(id="complete")
        incomplete = self.paper(id="incomplete", title="A different test paper")
        await llm_summarize.summarize_papers_async([complete, incomplete])
        self.assertTrue(llm_summarize.summary_is_complete(complete))
        self.assertNotIn("summary_zh", incomplete)
        self.assertIn("status=partial attempted=2 success=1", self.logs.getvalue())
        self.assertIn("failures=1", self.logs.getvalue())

    async def test_key_list_falls_back_only_when_effectively_empty(self):
        os.environ["LLM_API_KEYS"] = " , "
        os.environ["LLM_API_KEY"] = " single-key "
        self.assertEqual(llm_runtime.get_llm_api_keys(), ["single-key"])
        os.environ["LLM_API_KEYS"] = " alpha, , beta, alpha "
        self.assertEqual(llm_runtime.get_llm_api_keys(), ["alpha", "beta"])
        del os.environ["LLM_API_KEYS"]
        del os.environ["LLM_API_KEY"]
        os.environ["ANTHROPIC_API_KEY"] = "unrelated-provider-key"
        await llm_classify.classify_papers_with_llm_async([self.paper()])
        self.assertEqual(self.calls, [])
        self.assertIn("skipped=no_credentials", self.logs.getvalue())
