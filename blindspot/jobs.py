"""Minimal background-job runner so long tasks (downloads, installs) don't block the web UI."""

from __future__ import annotations

import threading
import traceback
import uuid
from typing import Any, Callable

from .store import iso_now

_MAX_LOG_LINES = 200
_MAX_JOBS = 20  # finished jobs beyond this are forgotten, oldest first


class JobLog:
    """Passed to each task: call it to log a line; call `.progress(done, total, label)` to report progress."""

    def __init__(self, job: dict[str, Any], lock: threading.Lock) -> None:
        self._job = job
        self._lock = lock

    def __call__(self, message: str) -> None:
        with self._lock:
            self._job["log"].append(message)
            del self._job["log"][:-_MAX_LOG_LINES]

    def progress(self, done: int, total: int, label: str = "") -> None:
        with self._lock:
            self._job["progress"] = {"done": done, "total": total, "label": label, "at": iso_now()}


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def running(self, kind: str) -> dict[str, Any] | None:
        with self._lock:
            for job in self._jobs.values():
                if job["kind"] == kind and job["state"] == "running":
                    return {**job, "log": list(job["log"])}
        return None

    def _prune(self) -> None:
        finished = [job_id for job_id, job in self._jobs.items() if job["state"] != "running"]
        for job_id in finished[: max(0, len(self._jobs) - _MAX_JOBS)]:
            del self._jobs[job_id]

    def start(self, kind: str, task: Callable[[JobLog], Any]) -> dict[str, Any]:
        existing = self.running(kind)
        if existing:
            return existing
        job_id = uuid.uuid4().hex[:12]
        job = {"id": job_id, "kind": kind, "state": "running", "started_at": iso_now(),
               "finished_at": None, "log": [], "error": None, "progress": None}
        with self._lock:
            self._jobs[job_id] = job
            self._prune()
        log = JobLog(job, self._lock)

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
        return {**job, "log": list(job["log"])}

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return {**job, "log": list(job["log"])} if job else None
