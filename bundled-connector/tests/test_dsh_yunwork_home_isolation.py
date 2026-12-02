"""YunWork 与 DSH 的数据目录、会合点隔离契约。

provider_config 通过 stub 加载，避免本测试依赖 pydantic/meshcall 等运行时依赖。
"""

import contextlib
import importlib.util
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

CONNECTOR_ROOT = Path(os.environ.get("CONNECTOR_TEST_ROOT") or Path(__file__).resolve().parents[1]).resolve()
PROVIDER_CONFIG_PATH = CONNECTOR_ROOT / "connector" / "runtimes" / "dsh" / "provider_config.py"
YUNWORK_PROVIDER_PATH = CONNECTOR_ROOT / "connector" / "runtimes" / "yunwork" / "provider.py"


def _canonical(path) -> str:
    return os.path.realpath(os.path.abspath(str(path)))


def _base_stubs():
    """Build the minimal connector package the provider modules import at load time."""
    runtime_owner = types.ModuleType("connector.core.runtime_owner")
    runtime_owner.system_home = lambda: Path.home()
    core = types.ModuleType("connector.core")
    core.runtime_owner = runtime_owner

    protocol = types.ModuleType("connector.runtime_protocol")
    protocol.RuntimeInvalidRequestError = ValueError
    protocol.RuntimeResourceClaim = type("RuntimeResourceClaim", (), {})
    protocol.RuntimeSourceKey = type("RuntimeSourceKey", (), {})
    filesystem = types.ModuleType("connector.runtime_protocol.filesystem")
    filesystem.canonical_path = _canonical
    filesystem.filesystem_resource_key = lambda value: str(value)
    protocol.filesystem = filesystem

    dsh = types.ModuleType("connector.runtimes.dsh")
    dsh.discovery = types.SimpleNamespace(discover=lambda *a, **k: None, probe=lambda *a, **k: None)
    dsh_provider = types.ModuleType("connector.runtimes.dsh.provider")

    class FakeDshProvider:
        def __init__(self, discoverer=None, prober=None):
            self.discoverer = discoverer
            self.prober = prober
            self._last_values = {}

    dsh_provider.DshProvider = FakeDshProvider

    package = types.ModuleType("connector")
    package.core = core
    package.runtime_protocol = protocol
    runtimes = types.ModuleType("connector.runtimes")
    runtimes.dsh = dsh

    return {
        "connector": package,
        "connector.core": core,
        "connector.core.runtime_owner": runtime_owner,
        "connector.runtime_protocol": protocol,
        "connector.runtime_protocol.filesystem": filesystem,
        "connector.runtimes": runtimes,
        "connector.runtimes.dsh": dsh,
        "connector.runtimes.dsh.provider": dsh_provider,
    }


def _load(name, path, stubs):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    with mock.patch.dict(sys.modules, stubs):
        spec.loader.exec_module(module)
    return module


def _load_provider_config():
    return _load("dsh_provider_config", PROVIDER_CONFIG_PATH, _base_stubs())


provider_config = _load_provider_config()


def _load_yunwork_provider():
    stubs = _base_stubs()
    stubs["connector.runtimes.dsh"].provider_config = provider_config
    stubs["connector.runtimes.dsh.provider_config"] = provider_config
    return _load("yunwork_provider", YUNWORK_PROVIDER_PATH, stubs)


@contextlib.contextmanager
def connector_env(**values):
    """Set or delete connector env vars for the duration of the block."""
    with mock.patch.dict(os.environ, {}, clear=False):
        for key, value in values.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        yield


class DshYunworkHomeIsolationTests(unittest.TestCase):
    def test_polluted_dsh_home_equal_to_yunwork_home_falls_back_to_default_dsh(self):
        with tempfile.TemporaryDirectory() as tmp, connector_env(
            YUNWORK_HOME=os.path.join(tmp, ".yunwork"),
            DSH_HOME=os.path.join(tmp, ".yunwork"),
            YUNWORK_ANYWHERE_RUNTIME_TYPE=None,
        ):
            resolved_yunwork = provider_config.dsh_home({}, runtime_type="yunwork")
            resolved_dsh = provider_config.dsh_home({}, runtime_type="dsh")

            self.assertEqual(str(resolved_yunwork), _canonical(Path(os.environ["YUNWORK_HOME"])))
            self.assertEqual(str(resolved_dsh), _canonical(Path.home() / ".dsh"))
            self.assertNotEqual(str(resolved_dsh), str(resolved_yunwork))

    def test_independent_dsh_home_is_still_honored(self):
        with tempfile.TemporaryDirectory() as tmp, connector_env(
            YUNWORK_HOME=os.path.join(tmp, ".yunwork"),
            DSH_HOME=os.path.join(tmp, ".custom-dsh"),
            YUNWORK_ANYWHERE_RUNTIME_TYPE=None,
        ):
            resolved_dsh = provider_config.dsh_home({}, runtime_type="dsh")

            self.assertEqual(str(resolved_dsh), _canonical(os.environ["DSH_HOME"]))

    def test_branded_rendezvous_prefers_yunwork_home(self):
        with tempfile.TemporaryDirectory() as tmp, connector_env(
            YUNWORK_HOME=os.path.join(tmp, "branded-home"),
            DSH_HOME=None,
            YUNWORK_ANYWHERE_RUNTIME_TYPE=None,
        ):
            rendezvous = provider_config.bridge_directory("yunwork")

            self.assertEqual(
                str(rendezvous),
                _canonical(Path(os.environ["YUNWORK_HOME"]) / "anywhere" / "dsh-bridge"),
            )
            self.assertNotIn(".agents-anywhere", str(rendezvous))

    def test_forced_yunwork_runtime_keeps_rendezvous_under_yunwork_home(self):
        with tempfile.TemporaryDirectory() as tmp, connector_env(
            YUNWORK_HOME=os.path.join(tmp, "branded-home"),
            DSH_HOME=None,
            YUNWORK_ANYWHERE_RUNTIME_TYPE="yunwork",
        ):
            # The Web request may still ask for runtime_type="dsh"; the forced runtime owns the rendezvous.
            rendezvous = provider_config.bridge_directory("dsh")

            self.assertEqual(
                str(rendezvous),
                _canonical(Path(os.environ["YUNWORK_HOME"]) / "anywhere" / "dsh-bridge"),
            )

    def test_rendezvous_falls_back_when_no_home_is_configured(self):
        with connector_env(
            YUNWORK_HOME=None,
            DSH_HOME=None,
            YUNWORK_ANYWHERE_RUNTIME_TYPE=None,
        ):
            self.assertEqual(
                str(provider_config.bridge_directory("yunwork")),
                _canonical(Path.home() / ".agents-anywhere" / "yunwork-bridge"),
            )
            self.assertEqual(
                str(provider_config.bridge_directory("dsh")),
                _canonical(Path.home() / ".agents-anywhere" / "dsh-bridge"),
            )

    def test_yunwork_data_home_respects_yunwork_home(self):
        with tempfile.TemporaryDirectory() as tmp, connector_env(
            YUNWORK_HOME=os.path.join(tmp, ".yunwork-custom"),
            DSH_HOME=None,
            YUNWORK_ANYWHERE_RUNTIME_TYPE="yunwork",
        ):
            provider = _load_yunwork_provider().YunworkProvider(discoverer=None, prober=None)

            self.assertEqual(provider._data_home({}), _canonical(os.environ["YUNWORK_HOME"]))
            self.assertEqual(provider._last_values["dshHome"], _canonical(os.environ["YUNWORK_HOME"]))

    def test_explicit_dsh_home_wins_over_yunwork_home(self):
        with tempfile.TemporaryDirectory() as tmp, connector_env(
            YUNWORK_HOME=os.path.join(tmp, ".yunwork-custom"),
            DSH_HOME=None,
            YUNWORK_ANYWHERE_RUNTIME_TYPE="yunwork",
        ):
            provider = _load_yunwork_provider().YunworkProvider(discoverer=None, prober=None)
            configured = os.path.join(tmp, ".configured")

            self.assertEqual(provider._data_home({"dshHome": configured}), _canonical(configured))

    def test_yunwork_data_home_defaults_to_dot_yunwork(self):
        with connector_env(
            YUNWORK_HOME=None,
            DSH_HOME=None,
            YUNWORK_ANYWHERE_RUNTIME_TYPE="yunwork",
        ):
            provider = _load_yunwork_provider().YunworkProvider(discoverer=None, prober=None)

            self.assertEqual(provider._data_home({}), _canonical(Path.home() / ".yunwork"))


if __name__ == "__main__":
    unittest.main()
