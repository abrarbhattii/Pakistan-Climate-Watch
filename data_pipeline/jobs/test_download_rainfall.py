from datetime import date, timedelta

import pandas as pd
import pytest

import data_pipeline.jobs.download_rainfall as mod


class FakeCollection:
    def __init__(self, features, filters=None):
        self.features = features
        self.filters = filters if filters is not None else []

    def filterDate(self, start, end):  # noqa: N802
        self.filters.append((start, end))
        features = [row for row in self.features if start <= row["date"] < end]
        return FakeCollection(features, self.filters)

    def select(self, _bands):
        return self

    def map(self, _fn):
        return self

    def flatten(self):
        return self

    def getInfo(self):
        return {"features": [{"properties": row} for row in self.features]}


class FakeEE:
    class Reducer:
        @staticmethod
        def mean():
            return "mean"


def test_download_writes_configured_output_and_includes_end_date(monkeypatch, tmp_path):
    start = date(2024, 1, 1)
    end = date(2024, 2, 5)
    features = []
    current = start
    while current <= end:
        features.append(
            {
                "date": current.isoformat(),
                "rainfall_mm": 1.23,
                "ADM2_CODE": 101,
                "ADM2_NAME": "District X",
                "ADM1_CODE": 10,
                "ADM1_NAME": "Province Y",
            }
        )
        current += timedelta(days=1)

    collection = FakeCollection(features)
    monkeypatch.setattr(mod, "ee", FakeEE)
    monkeypatch.setattr(mod, "initialize_gee", lambda: True)
    monkeypatch.setattr(mod, "resolve_window", lambda *_args: (start.isoformat(), end.isoformat()))
    monkeypatch.setattr(mod, "get_chirps_daily", lambda: collection)
    monkeypatch.setattr(mod, "get_pakistan_districts", lambda: object())

    out_file = tmp_path / "custom-data" / "rainfall.parquet"
    monkeypatch.setattr(mod, "OUTPUT_FILE", out_file)

    mod.download_rainfall()

    result = pd.read_parquet(out_file)
    assert len(result) == (end - start).days + 1
    assert result["date"].min() == start.isoformat()
    assert result["date"].max() == end.isoformat()
    assert collection.filters[0] == (start.isoformat(), (end + timedelta(days=1)).isoformat())


def test_download_rejects_invalid_iso_date(monkeypatch):
    monkeypatch.setattr(mod, "ee", FakeEE)
    monkeypatch.setattr(mod, "initialize_gee", lambda: True)
    monkeypatch.setattr(mod, "resolve_window", lambda *_args: ("2024/01/01", "2024-01-10"))
    monkeypatch.setattr(mod, "get_chirps_daily", lambda: FakeCollection([]))
    monkeypatch.setattr(mod, "get_pakistan_districts", lambda: object())

    with pytest.raises(ValueError):
        mod.download_rainfall()
