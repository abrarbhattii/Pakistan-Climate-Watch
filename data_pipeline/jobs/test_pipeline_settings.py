import pytest

from data_pipeline.config.pipeline_settings import REPO_ROOT, is_gee_enabled, resolve_data_dir


def test_data_dir_defaults_to_repository_data(monkeypatch):
    monkeypatch.delenv("DATA_DIR", raising=False)

    assert resolve_data_dir() == REPO_ROOT / "data"


def test_relative_data_dir_is_anchored_at_repository_root(monkeypatch):
    monkeypatch.setenv("DATA_DIR", "var/climate-data")

    assert resolve_data_dir() == REPO_ROOT / "var" / "climate-data"


def test_absolute_data_dir_is_preserved(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))

    assert resolve_data_dir() == tmp_path


@pytest.mark.parametrize("value", ["false", "0", "no", "off"])
def test_gee_can_be_explicitly_disabled(monkeypatch, value):
    monkeypatch.setenv("GEE_ENABLED", value)

    assert is_gee_enabled() is False


@pytest.mark.parametrize("value", ["true", "1", "yes", "on"])
def test_gee_can_be_explicitly_enabled(monkeypatch, value):
    monkeypatch.setenv("GEE_ENABLED", value)

    assert is_gee_enabled() is True


def test_gee_defaults_to_enabled(monkeypatch):
    monkeypatch.delenv("GEE_ENABLED", raising=False)

    assert is_gee_enabled() is True


def test_invalid_gee_flag_is_rejected(monkeypatch):
    monkeypatch.setenv("GEE_ENABLED", "sometimes")

    with pytest.raises(ValueError, match="GEE_ENABLED must be a boolean"):
        is_gee_enabled()
