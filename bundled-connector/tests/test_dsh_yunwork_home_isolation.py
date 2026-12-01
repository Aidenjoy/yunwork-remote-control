import importlib.util
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

CONNECTOR_ROOT = Path(__file__).resolve().parents[1]
PROVIDER_CONFIG_PATH = CONNECTOR_ROOT / "connector" / "runtimes" / "dsh" / "provider_config.py"


def load_provider_config():
    # Stub connector.core.runtime_owner so provider_config.py loads without pydantic.
    runtime_owner_mod = types.ModuleType("connector.core.runtime_owner")
    runtime_owner_mod.system_home = lambda: Path.home()
    core_mod = types.ModuleType("connector.core")
    core_mod.runtime_owner = runtime_owner_mod
    runtime_protocol_mod = types.ModuleType("connector.runtime_protocol")
    runtime_protocol_mod.RuntimeInvalidRequestError = ValueError
    filesystem_mod = types.ModuleType("connector.runtime_protocol.filesystem")
    filesystem_mod.canonical_path = lambda p: os.path.realpath(os.path.abspath(str(p)))
    runtime_protocol_mod.filesystem = filesystem_mod
    pkg_mod = types.ModuleType("connector")
    pkg_mod.core = core_mod
    pkg_mod.runtime_protocol = runtime_protocol_mod

    with mock.patch.dict(
        sys.modules,
        {
            "connector": pkg_mod,
            "connector.core": core_mod,
            "connector.core.runtime_owner": runtime_owner_mod,
            "connector.runtime_protocol": runtime_protocol_mod,
            "connector.runtime_protocol.filesystem": filesystem_mod,
        },
    ):
        spec = importlib.util.spec_from_file_location("dsh_provider_config", PROVIDER_CONFIG_PATH)
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        spec.loader.exec_module(module)
        return module


provider_config = load_provider_config()


class DshYunworkHomeIsolationTests(unittest.TestCase):
    def test_polluted_dsh_home_equal_to_yunwork_home_falls_back_to_default_dsh(self):
        with tempfile.TemporaryDirectory() as tmp:
            yunwork_dir = os.path.join(tmp, ".yunwork")
            with mock.patch.dict(
                os.environ,
                {"YUNWORK_HOME": yunwork_dir, "DSH_HOME": yunwork_dir},
                clear=False,
            ):
                resolved_yunwork = provider_config.dsh_home({}, runtime_type="yunwork")
                resolved_dsh = provider_config.dsh_home({}, runtime_type="dsh")

            self.assertEqual(
                str(resolved_yunwork),
                provider_config.canonical_path(Path(yunwork_dir)),
            )
            self.assertEqual(
                str(resolved_dsh),
                provider_config.canonical_path(Path.home() / ".dsh"),
            )
            self.assertNotEqual(str(resolved_dsh), str(resolved_yunwork))

    def test_independent_dsh_home_is_still_honored(self):
        with tempfile.TemporaryDirectory() as tmp:
            yunwork_dir = os.path.join(tmp, ".yunwork")
            custom_dsh_dir = os.path.join(tmp, ".custom-dsh")
            with mock.patch.dict(
                os.environ,
                {"YUNWORK_HOME": yunwork_dir, "DSH_HOME": custom_dsh_dir},
                clear=False,
            ):
                resolved_dsh = provider_config.dsh_home({}, runtime_type="dsh")

            self.assertEqual(
                str(resolved_dsh),
                provider_config.canonical_path(Path(custom_dsh_dir)),
            )


if __name__ == "__main__":
    unittest.main()
