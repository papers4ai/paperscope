"""Shared configuration, cache identity, and batch execution for paper enrichment."""

import asyncio
import hashlib
import json
import os
import sys
from contextlib import suppress
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

try:
    from tqdm import tqdm
except ImportError:
    tqdm = None


DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
DEFAULT_MODEL = "glm-4-flash"


class LLMRunError(RuntimeError):
    """A configured LLM stage could not reliably complete."""


class BatchResponseError(ValueError):
    """A batch can be retried or skipped without terminating the whole run."""


def get_llm_api_keys() -> list[str]:
    for name in ("LLM_API_KEYS", "LLM_API_KEY"):
        keys = [key.strip() for key in os.environ.get(name, "").split(",") if key.strip()]
        if keys:
            return list(dict.fromkeys(keys))
    return []


def get_batch_limits(batch_variable: str, default_batch: int) -> tuple[int, int, int]:
    def positive_env(name: str, default: int) -> int:
        try:
            value = int(os.environ.get(name) or default)
        except ValueError:
            value = 0
        if value < 1:
            raise LLMRunError(f"{name} must be a positive integer")
        return value

    return (
        positive_env(batch_variable, default_batch),
        positive_env("LLM_CONCURRENCY", 10),
        positive_env("LLM_SAVE_EVERY", 1),
    )


def _fatal_reason(error: Exception, status: int | None) -> str | None:
    if status in (401, 403):
        return f"authentication or permission rejected (HTTP {status})"
    if status == 404:
        return "model or endpoint not found (HTTP 404)"
    if status in (400, 422):
        message = str(error).lower()
        if ("model" in message or "模型" in message) and any(
            part in message for part in (
                "not found", "not support", "does not exist", "unsupported",
                "invalid", "unknown", "unavailable", "不存在", "不支持", "无效",
            )
        ):
            return f"model configuration rejected (HTTP {status})"
    return None


async def request_json(client, model: str, prompt: str, *, tokens: int, temperature: float) -> list:
    delay = 30.0
    for attempt in range(6):
        try:
            response = await client.chat.completions.create(
                model=model, max_tokens=tokens, temperature=temperature,
                messages=[{"role": "user", "content": prompt}],
            )
            break
        except Exception as error:
            status = getattr(error, "status_code", None)
            fatal = _fatal_reason(error, status)
            if fatal:
                raise LLMRunError(fatal) from None
            retryable = status in (408, 429) or (isinstance(status, int) and status >= 500)
            retryable = retryable or isinstance(error, (TimeoutError, ConnectionError))
            retryable = retryable or type(error).__name__ in ("APIConnectionError", "APITimeoutError")
            if not retryable or attempt == 5:
                code = f"HTTP {status}" if isinstance(status, int) else "connection/request error"
                raise BatchResponseError(code) from None
            await asyncio.sleep(delay)
            delay = min(delay * 1.5, 180)

    try:
        text = (response.choices[0].message.content or "").strip()
        if text.startswith("```"):
            text = text.split("```", 2)[1].removeprefix("json").strip()
        results = json.loads(text)
    except (AttributeError, IndexError, TypeError, ValueError):
        raise BatchResponseError("invalid JSON response") from None
    if not isinstance(results, list):
        raise BatchResponseError("expected a JSON array")
    return results


class LLMRun:
    def __init__(self, task: str, prompt_version: str, cache_file: str, api_keys: list[str]):
        self.task = task
        self.prompt_version = prompt_version
        self.api_keys = api_keys
        self.base_url = (os.environ.get("LLM_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/")
        self.model = (os.environ.get("LLM_MODEL") or DEFAULT_MODEL).strip()
        try:
            endpoint = urlsplit(self.base_url)
            if endpoint.scheme not in ("http", "https") or not endpoint.hostname or not self.model:
                raise ValueError
        except ValueError:
            raise LLMRunError(f"{task}: invalid LLM_BASE_URL or LLM_MODEL") from None
        self.provider = endpoint.hostname
        self.model_label = "[redacted]" if any(key in self.model for key in api_keys) else self.model
        # Use the full endpoint in the digest, without exposing paths or URL credentials.
        identity = json.dumps([self.base_url, self.model, prompt_version])
        self.namespace = hashlib.sha256(identity.encode()).hexdigest()
        self.cache_file = Path(cache_file)
        self.cache = self._load_cache()
        self.cache_dirty = False
        self.clients = []
        self.attempted = set()
        print(
            f"[llm {self.task}] model={self.model_label!r} provider={self.provider!r} "
            f"prompt={self.prompt_version} keys={len(self.api_keys)}",
            flush=True,
        )

    def _load_cache(self) -> dict:
        try:
            state = json.loads(self.cache_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if (isinstance(state, dict) and state.get("namespace") == self.namespace
                and isinstance(state.get("entries"), dict)):
            return state["entries"]
        return {}

    def cache_result(self, paper_id: str, result: dict) -> None:
        if paper_id:
            self.cache[paper_id] = result
            self.cache_dirty = True

    def flush_cache(self) -> None:
        if not self.cache_dirty:
            return
        temp_path = None
        try:
            self.cache_file.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.cache_file.parent,
                                    delete=False) as temp:
                temp_path = Path(temp.name)
                json.dump({"namespace": self.namespace, "entries": self.cache}, temp, ensure_ascii=False)
            temp_path.replace(self.cache_file)
        except OSError:
            raise LLMRunError(f"{self.task}: cannot save the local LLM cache") from None
        finally:
            if temp_path:
                with suppress(OSError):
                    temp_path.unlink(missing_ok=True)
        self.cache_dirty = False

    def report(self, *, pending: int, preexisting: int, cache_hits: int, success: int,
               retried: int = 0, incomplete: int = 0, failed: bool = False) -> None:
        # Print explicitly so the CLI needs no logging setup to surface these in Actions.
        attempted = len(self.attempted)
        status = "failed" if failed else "partial" if pending > success else "ok"
        print(
            f"[llm {self.task}] status={status} "
            f"attempted={attempted} success={success} cache_hits={cache_hits} "
            f"preexisting={preexisting} failures={attempted - success} "
            f"unattempted={pending - attempted} retried={retried} incomplete={incomplete}",
            flush=True,
        )

    async def run_batches(self, entries, batch_size, concurrency, request, accept, *,
                          save_every: int, show_progress: bool = True) -> None:
        if not entries:
            return
        if not self.clients:
            try:
                from openai import AsyncOpenAI

                self.clients = [
                    AsyncOpenAI(api_key=key, base_url=self.base_url, timeout=120.0, max_retries=0)
                    for key in self.api_keys
                ]
            except Exception:
                raise LLMRunError(f"{self.task}: could not initialize the configured LLM client") from None

        limits = [asyncio.Semaphore(concurrency) for _ in self.clients]

        async def run_batch(batch_num, batch):
            key_idx = batch_num % len(self.clients)
            async with limits[key_idx]:
                self.attempted.update(index for index, _ in batch)
                try:
                    results = await request([paper for _, paper in batch], self.clients[key_idx], self.model)
                except BatchResponseError as error:
                    print(f"[llm {self.task}] batch={batch_num + 1} error={error}", flush=True)
                    results = []
            return batch, results

        batches = [entries[i:i + batch_size] for i in range(0, len(entries), batch_size)]
        tasks = [asyncio.create_task(run_batch(i, batch)) for i, batch in enumerate(batches)]
        progress = None
        if show_progress and tqdm is not None:
            progress = tqdm(
                total=len(entries), desc=f"LLM {self.task} attempted", unit="paper",
                dynamic_ncols=True, mininterval=0.1 if sys.stderr.isatty() else 60,
                ascii=not sys.stderr.isatty(), file=sys.stderr,
            )
        try:
            for complete_count, task in enumerate(asyncio.as_completed(tasks), 1):
                batch, results = await task
                accept(batch, results)
                if progress is not None:
                    progress.update(len(batch))
                if complete_count % save_every == 0:
                    self.flush_cache()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if progress is not None:
                progress.close()
