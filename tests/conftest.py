"""Shared fixtures. Test data in tests/data is small, hand-checked sample data used only by tests."""

from __future__ import annotations

import shutil
from dataclasses import replace
from pathlib import Path

import pytest

from blindspot.config import load_settings
from blindspot.store import iso_now, write_json

DATA = Path(__file__).parent / "data"


@pytest.fixture()
def settings(tmp_path):
    base = replace(load_settings(), data_dir=tmp_path / "data", github_token=None)
    base.ensure_dirs()
    for source, name in (("satcat_sample.csv", "satcat.csv"), ("gp_sample.json", "gp_active.json")):
        shutil.copy(DATA / source, base.raw_dir / name)
        write_json(base.raw_dir / f"{name}.meta.json", {"url": "test", "fetched_at": iso_now(), "bytes": 0})
    return base
