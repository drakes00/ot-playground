"""Unit tests for common.py — the operator client's connection helper and
register map, hand-copied from backend/src/registers.js (see this
module's own docstring), same convention as attacks/common.py.

The register-map sync test mirrors
`backend/test/frontendWorldConstantsSync.test.js`'s approach (regex-extract
the other language's source at test time) — nothing previously caught a
drift here if registers.js changed without this copy following.
"""

import re
from pathlib import Path

import pytest

import common

REGISTERS_JS_PATH = Path(__file__).parent.parent / "backend" / "src" / "registers.js"


def _extract_object_block(source, name):
    match = re.search(rf"const {name} = Object\.freeze\(\{{(.*?)\}}\);", source, re.DOTALL)
    assert match, (
        f"registers.js no longer declares `const {name} = Object.freeze({{...}});` "
        "— update this test's regex if it was intentionally refactored"
    )
    return {key: int(value) for key, value in re.findall(r"(\w+):\s*(\d+)", match.group(1))}


def _extract_const(source, name):
    match = re.search(rf"const {name} = (\d+);", source)
    assert match, f"registers.js no longer declares `const {name} = <number>;`"
    return int(match.group(1))


@pytest.fixture(scope="module")
def registers_js_source():
    return REGISTERS_JS_PATH.read_text()


def test_unit_id_matches_registers_js(registers_js_source):
    assert common.UNIT_ID == _extract_const(registers_js_source, "UNIT_ID")


def test_coil_addresses_match_registers_js(registers_js_source):
    coils = _extract_object_block(registers_js_source, "COILS")
    assert common.RUN == coils["RUN"]
    assert common.MOTOR == coils["MOTOR"]
    assert common.NOZZLE == coils["NOZZLE"]
    assert common.MOTOR_MAINTENANCE == coils["MOTOR_MAINTENANCE"]
    assert common.NOZZLE_MAINTENANCE == coils["NOZZLE_MAINTENANCE"]


def test_discrete_input_addresses_match_registers_js(registers_js_source):
    discrete_inputs = _extract_object_block(registers_js_source, "DISCRETE_INPUTS")
    assert common.LEVEL == discrete_inputs["LEVEL"]
    assert common.CONTACT == discrete_inputs["CONTACT"]


class _FakeClient:
    """Stand-in for pymodbus's ModbusTcpClient — connect() only, since
    that's all common.connect() touches."""

    def __init__(self, connect_result=True):
        self._connect_result = connect_result

    def connect(self):
        return self._connect_result


def test_connect_returns_client_on_success(monkeypatch):
    fake = _FakeClient(connect_result=True)
    monkeypatch.setattr(common, "ModbusTcpClient", lambda host, port: fake)
    assert common.connect("127.0.0.1", 502) is fake


def test_connect_exits_on_failure(monkeypatch, capsys):
    fake = _FakeClient(connect_result=False)
    monkeypatch.setattr(common, "ModbusTcpClient", lambda host, port: fake)
    with pytest.raises(SystemExit) as exc_info:
        common.connect("127.0.0.1", 502)
    assert exc_info.value.code == 1
    assert "Unable to connect" in capsys.readouterr().err
