"""Minimal background-job runner so long tasks (downloads, installs) don't block the web UI."""

from __future__ import annotations

import threading
import traceback
import uuid
from typing import Any, Callable

from .store import iso_now

_MAX_LOG_LINES = 200


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def running(self, kind: str) -> dict[str, Any] | None:
        with self._lock:
            for job in self._jobs.values():
                if job["kind"] == kind and job["state"] == "running":
                    return dict(job)
        return None

    def start(self, kind: str, task: Callable[[Callable[[str], None]], Any]) -> dict[str, Any]:
        existing = self.running(kind)
        if existing:
            return existing
        job_id = uuid.uuid4().hex[:12]
        job = {"id": job_id, "kind": kind, "state": "running", "started_at": iso_now(),
               "finished_at": None, "log": [], "error": None}
        with self._lock:
            self._jobs[job_id] = job

        def log(message: str) -> None:
            with self._lock:
                job["log"].append(message)
                del job["log"][:-_MAX_LOG_LINES]

        def runner() -> None:
            try:
                task(log)
                state, error = "done", None
            except Exception as exc:  # surfaced to the UI instead of crashing the server
                state, error = "failed", f"{type(exc).__name__}: {exc}"
                log(traceback.format_exc().splitlines()[-1])
            with self._lock:
                job.update(state=state, error=error, finished_at=iso_now())

        threading.Thread(target=runner, daemon=True, name=f"job-{kind}").start()
        return dict(job)

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return {**job, "log": list(job["log"])} if job else None
