"""`requirements.txt` is generated from `pyproject.toml` and must stay in sync.

Standard library only, so the check runs anywhere. The file holds runtime pins
for reproducible installs (Render installs with `pip install .`), so it must
name every runtime dependency of the project and must not hold an editable,
VCS, file or path requirement.
"""

import re
import tomllib
from pathlib import Path

import pytest

BACKEND = Path(__file__).parent.parent
PYPROJECT = BACKEND / "pyproject.toml"
REQUIREMENTS = BACKEND / "requirements.txt"

_NAME = re.compile(r"^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)")


def normalize(name: str) -> str:
    """The PEP 503 normalized form of a distribution name."""
    return re.sub(r"[-_.]+", "-", name).lower()


def requirement_name(requirement: str) -> str:
    """The normalized distribution name of a requirement string (extras, versions, markers dropped)."""
    found = _NAME.match(requirement)
    assert found is not None, f"not a requirement: {requirement!r}"
    return normalize(found.group(1))


def requirement_lines(text: str) -> list[str]:
    """Requirement lines: comments and blank lines removed."""
    lines = (line.split(" #", 1)[0].strip() for line in text.splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def forbidden(line: str) -> bool:
    """Editable, VCS, file, URL, direct-reference or local-path requirement, or any pip option."""
    return (
        line.startswith("-")
        or "git+" in line
        or "file:" in line
        or "://" in line
        or "@" in line
        or "/" in line
        or "\\" in line
        or line.startswith(".")
    )


def runtime_dependencies() -> set[str]:
    data = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))
    return {requirement_name(dep) for dep in data["project"]["dependencies"]}


def pinned_names() -> set[str]:
    # Forbidden lines are reported by their own test, not parsed as names.
    lines = requirement_lines(REQUIREMENTS.read_text("utf-8"))
    return {requirement_name(line) for line in lines if not forbidden(line)}


def test_every_runtime_dependency_is_in_requirements():
    missing = runtime_dependencies() - pinned_names()
    assert not missing, f"missing from requirements.txt: {sorted(missing)}"


def test_boto3_and_botocore_are_pinned():
    pins = {
        requirement_name(line): line
        for line in requirement_lines(REQUIREMENTS.read_text("utf-8"))
        if not forbidden(line)
    }
    assert re.fullmatch(r"boto3==\d+(\.\d+)*", pins["boto3"])
    assert re.fullmatch(r"botocore==\d+(\.\d+)*", pins["botocore"])


def test_requirements_has_no_editable_vcs_file_or_path_lines():
    offenders = [
        line for line in requirement_lines(REQUIREMENTS.read_text("utf-8")) if forbidden(line)
    ]
    assert offenders == []


def test_every_line_is_an_exact_pin():
    lines = requirement_lines(REQUIREMENTS.read_text("utf-8"))
    assert lines
    for line in lines:
        assert re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*==[A-Za-z0-9.+!_-]+", line), line


def test_the_project_itself_and_dev_tools_are_not_pinned():
    pins = pinned_names()
    project = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))["project"]
    assert normalize(project["name"]) not in pins
    assert not pins & {"pytest", "pytest-asyncio", "pluggy", "iniconfig"}


def test_the_header_says_how_to_regenerate_the_file():
    head = REQUIREMENTS.read_text("utf-8").splitlines()[:3]
    assert head[0].startswith("# Generated from pyproject.toml runtime dependencies")
    assert head[1].startswith("# Regenerate: ") and "pip freeze --exclude-editable" in head[1]
    assert "pip install ." in head[2]


# --- the checks themselves -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "name,expected",
    [
        ("Pydantic_Core", "pydantic-core"),
        ("typing.extensions", "typing-extensions"),
        ("PyYAML", "pyyaml"),
        ("zope--interface", "zope-interface"),
    ],
)
def test_names_are_normalized_as_in_pep_503(name, expected):
    assert normalize(name) == expected


@pytest.mark.parametrize(
    "requirement,expected",
    [
        ("uvicorn[standard]>=0.29", "uvicorn"),
        ("faiss-cpu>=1.8", "faiss-cpu"),
        ("pydantic_core==2.50.5", "pydantic-core"),
        ("fastapi", "fastapi"),
        ('numpy>=1.26; python_version >= "3.11"', "numpy"),
    ],
)
def test_requirement_names_drop_extras_versions_and_markers(requirement, expected):
    assert requirement_name(requirement) == expected


@pytest.mark.parametrize(
    "line",
    [
        "-e git+ssh://git@github.com/diegodev-01/Cassette.git@0370187#egg=mixtape_backend&subdirectory=backend",
        "--editable ./backend",
        "git+https://github.com/example/pkg.git",
        "pkg @ file:///tmp/pkg",
        "file:///tmp/pkg",
        "./backend",
        "/abs/path/pkg",
        "pkg @ https://example.com/pkg.whl",
        "-r other.txt",
    ],
)
def test_forbidden_lines_are_detected(line):
    assert forbidden(line)


@pytest.mark.parametrize("line", ["boto3==1.44.18", "pydantic_core==2.50.5", "PyYAML==6.0.4"])
def test_plain_pins_are_allowed(line):
    assert not forbidden(line)


def test_a_missing_dependency_would_be_reported():
    pins = pinned_names() - {"boto3"}
    assert "boto3" in runtime_dependencies() - pins
