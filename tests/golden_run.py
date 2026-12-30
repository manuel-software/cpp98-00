#!/usr/bin/env python3
"""golden-run: run programs and compare what they do with a recording.

Settings live in golden.cfg. https://github.com/manuel-software/golden-run
"""

from __future__ import annotations

import argparse
import configparser
import contextlib
import difflib
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import groupby
from pathlib import Path

__version__ = "0.1.0"

Rule = Callable[[str], str]

SETTINGS = {
    "run": {"cases", "table", "recordings", "command", "cwd", "timeout", "stderr", "refuse", "variant"},
    "build": {"command", "clean"},
    "rules": {"stdout", "stderr"},
}
PLACEHOLDER = re.compile(r"\{([A-Za-z_]\w*)\}")
DIFF_LINES = 40


class SetupError(Exception):
    """Something is wrong with the settings or the cases, so nothing can be tested."""


class GroupError(Exception):
    """One group could not be built. The others still run."""


@dataclass(frozen=True)
class Config:
    root: Path
    cases: Path | None
    table: Path | None
    recordings: Path | None
    command: list[str]
    in_group: bool
    timeout: float
    ignore_stderr: bool
    refuse: re.Pattern[str] | None
    variant: str
    build: str
    clean: str
    vars: dict[str, str]
    env: dict[str, str]
    stdout_rules: list[Rule]
    stderr_rules: list[Rule]


@dataclass(frozen=True)
class Case:
    group: str
    name: str
    args: list[str]
    stdout: Path
    folder: Path | None = None

    @property
    def label(self) -> str:
        return f"{self.group}/{self.name}"


@dataclass(frozen=True)
class Outcome:
    stdout: bytes
    stderr: bytes
    status: int
    problem: str = ""


def to_text(data: bytes) -> str:
    return data.decode("utf-8", "surrogateescape")


def to_bytes(text: str) -> bytes:
    return text.encode("utf-8", "surrogateescape")


def expand(text: str, values: dict[str, str]) -> str:
    def value(match: re.Match[str]) -> str:
        name = match.group(1)
        if name not in values:
            raise SetupError(
                f"golden.cfg: {{{name}}} is not something I can fill in; known: {', '.join(sorted(values))}"
            )

        return values[name]

    return PLACEHOLDER.sub(value, text)


def expand_shell(text: str, values: dict[str, str]) -> str:
    return PLACEHOLDER.sub(lambda m: shlex.quote(values[m.group(1)]) if m.group(1) in values else m.group(0), text)


def split_rule(text: str) -> list[str]:
    delimiter = text[1]
    parts = [""]
    position = 2
    while position < len(text):
        pair = text[position : position + 2]
        if pair[0] == "\\" and len(pair) == 2:
            parts[-1] += delimiter if pair[1] == delimiter else pair
            position += 2
            continue

        if pair[0] == delimiter:
            parts.append("")
        else:
            parts[-1] += pair[0]
        position += 1

    return parts


def substitution(text: str) -> Rule:
    parts = split_rule(text)
    if len(parts) != 3 or set(parts[2]) - set("im"):
        raise SetupError(f"golden.cfg: write the rule {text} as s/pattern/replacement/ with optional flags i and m")

    flags = (re.IGNORECASE if "i" in parts[2] else 0) | (re.MULTILINE if "m" in parts[2] else 0)
    try:
        pattern = re.compile(parts[0], flags)
        pattern.sub(parts[1], "")
    except (re.error, IndexError) as error:
        raise SetupError(f"golden.cfg: the rule {text} does not work: {error}") from error

    return lambda output: pattern.sub(parts[1], output)


def keep_last_state(output: str) -> str:
    return "\n".join(line.split("\r")[-1] for line in output.split("\n"))


def sort_sets(output: str) -> str:
    def ordered(match: re.Match[str]) -> str:
        return "{" + ", ".join(sorted(match.group(0)[1:-1].split(", "))) + "}"

    return re.sub(r"^\{'[^']*'(?:, '[^']*')*\}$", ordered, output, flags=re.MULTILINE)


def parse_rules(text: str, root: Path) -> list[Rule]:
    named: dict[str, Rule] = {
        "addresses": lambda output: re.sub(r"0x[0-9a-fA-F]{6,}", "0xADDRESS", output),
        "progress": keep_last_state,
        "root": lambda output: output.replace(f"{root}{os.sep}", "<repo>/"),
        "sets": sort_sets,
    }
    rules: list[Rule] = []
    for line in filter(None, map(str.strip, text.splitlines())):
        if line in named:
            rules.append(named[line])
        elif re.match(r"s[^\w\s\\]", line):
            rules.append(substitution(line))
        else:
            raise SetupError(f"golden.cfg: no rule is called {line}; use {', '.join(named)} or s/pattern/replacement/")

    return rules


def shell(command: str, cwd: Path) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        ["sh", "-c", command], cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
    )


def load_config(path: Path) -> Config:
    parser = configparser.ConfigParser(interpolation=None, delimiters=("=",))
    parser.optionxform = str  # pyright: ignore[reportAttributeAccessIssue]
    try:
        with path.open(encoding="utf-8") as file:
            parser.read_file(file)
    except (OSError, UnicodeDecodeError, configparser.Error) as error:
        raise SetupError(f"cannot read the settings: {error}") from error

    for section in parser.sections():
        if section in ("env", "vars"):
            continue
        if section not in SETTINGS:
            raise SetupError(f"golden.cfg: there is no section [{section}]")
        for key in parser[section]:
            if key not in SETTINGS[section]:
                raise SetupError(f"golden.cfg: [{section}] has no setting called {key}")

    def get(section: str, key: str, default: str = "") -> str:
        return parser.get(section, key, fallback=default).strip()

    def choice(key: str, options: tuple[str, str]) -> str:
        value = get("run", key, options[0])
        if value not in options:
            raise SetupError(f"golden.cfg: {key} is {options[0]} or {options[1]}, not {value}")

        return value

    def folder(key: str) -> Path | None:
        value = get("run", key)
        return root / value if value else None

    def pairs(section: str) -> dict[str, str]:
        return {key: value.strip() for key, value in parser.items(section)} if parser.has_section(section) else {}

    root = path.resolve().parent
    if not get("run", "command"):
        raise SetupError("golden.cfg: [run] needs a command")
    if not get("run", "cases") and not (get("run", "table") and get("run", "recordings")):
        raise SetupError("golden.cfg: [run] needs cases, or a table with its recordings")

    try:
        timeout = float(get("run", "timeout", "10"))
        refuse = re.compile(get("run", "refuse")) if get("run", "refuse") else None
        command = shlex.split(get("run", "command"))
    except (ValueError, re.error) as error:
        raise SetupError(f"golden.cfg: check timeout, refuse and command in [run]: {error}") from error

    variant = ""
    if get("run", "variant"):
        result = shell(get("run", "variant"), root)
        if result.returncode:
            raise SetupError(f"golden.cfg: the variant command failed: {to_text(result.stdout).strip()}")
        variant = to_text(result.stdout).strip()

    return Config(
        root=root,
        cases=folder("cases"),
        table=folder("table"),
        recordings=folder("recordings"),
        command=command,
        in_group=choice("cwd", ("temp", "group")) == "group",
        timeout=timeout,
        ignore_stderr=choice("stderr", ("compare", "ignore")) == "ignore",
        refuse=refuse,
        variant=variant,
        build=get("build", "command"),
        clean=get("build", "clean"),
        vars=pairs("vars"),
        env=pairs("env"),
        stdout_rules=parse_rules(get("rules", "stdout"), root),
        stderr_rules=parse_rules(get("rules", "stderr"), root),
    )


def folder_cases(base: Path) -> Iterator[Case]:
    for folder in sorted(path for path in base.glob("*/*") if path.is_dir()):
        args_file = folder / "args"
        args = to_text(args_file.read_bytes()).removesuffix("\n").split("\n") if args_file.is_file() else []
        if args == [""]:
            args = []

        yield Case(folder.parent.name, folder.name, args, folder / "stdout", folder)


def table_cases(table: Path, recordings: Path) -> Iterator[Case]:
    seen: set[str] = set()
    if not table.is_file():
        return

    for number, line in enumerate(table.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue

        where = f"{table.name}:{number}"
        cells = [cell.strip() for cell in line.split("|", 3)]
        if len(cells) < 3 or not all(cells[:2]) or "/" in cells[0]:
            raise SetupError(f"{where}: write each case as name | group | arguments | note")

        name, group, command = cells[:3]
        if name in seen:
            raise SetupError(f'{where}: "{name}" is there twice')
        seen.add(name)

        try:
            args = shlex.split(command)
        except ValueError as error:
            raise SetupError(f"{where}: {error}") from error

        yield Case(group, name, args, recordings / f"{name}.txt")


def find_cases(config: Config, wanted: list[str]) -> list[Case]:
    cases = list(folder_cases(config.cases)) if config.cases else []
    if config.table and config.recordings:
        cases += table_cases(config.table, config.recordings)
    if not cases:
        raise SetupError("no cases found")

    for name in wanted:
        if not any(name in (case.group, case.name, case.label) for case in cases):
            raise SetupError(f'nothing is called "{name}"; see --list')

    chosen = [case for case in cases if not wanted or {case.group, case.name, case.label} & set(wanted)]

    return sorted(chosen, key=lambda case: case.group)


def execute(command: list[str], cwd: Path, env: dict[str, str], stdin: Path | None, timeout: float) -> Outcome:
    with open(stdin or os.devnull, "rb") as source:
        try:
            process = subprocess.Popen(
                command,
                cwd=cwd,
                env=env,
                stdin=source,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
        except (OSError, ValueError) as error:
            return Outcome(b"", b"", 0, f"could not start: {error}")

    try:
        stdout, stderr = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        kill_group(process.pid)
        stdout, stderr = process.communicate()
        return Outcome(stdout, stderr, 0, f"still running after {timeout:g} s")
    except BaseException:
        kill_group(process.pid)
        raise

    status = process.returncode

    return Outcome(stdout, stderr, status if status >= 0 else 128 - status)


def kill_group(pid: int) -> None:
    with contextlib.suppress(ProcessLookupError):
        os.killpg(pid, signal.SIGKILL)


def show_diff(name: str, want: bytes, got: bytes) -> list[str]:
    def lines(data: bytes) -> list[str]:
        return [
            repr(line)[1:-1] if not line.isprintable() else line for line in data.decode("utf-8", "replace").split("\n")
        ]

    diff = list(difflib.unified_diff(lines(want), lines(got), f"{name} recorded", f"{name} now", lineterm="", n=2))
    if len(diff) > DIFF_LINES:
        diff = [*diff[:DIFF_LINES], f"... {len(diff) - DIFF_LINES} more lines"]

    return diff


def write_if_changed(path: Path, data: bytes | None) -> bool:
    if data is None:
        if not path.exists():
            return False
        path.unlink()
        return True

    if path.is_file() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)

    return True


class Runner:
    def __init__(self, config: Config, update: bool) -> None:
        self.config: Config = config
        self.update: bool = update
        self.passed: int = 0
        self.failed: int = 0
        self.color: bool = sys.stdout.isatty() and "NO_COLOR" not in os.environ

    def fail(self, label: str, reasons: list[str], details: list[str]) -> None:
        self.failed += 1
        line = f"FAIL  {label}: {'; '.join(reasons)}"
        print(f"\033[31m{line}\033[0m" if self.color else line)
        for detail in details:
            print(f"      {detail}")

    def run(self, cases: list[Case]) -> None:
        for group, members in groupby(cases, key=lambda case: case.group):
            try:
                try:
                    values = self.prepare(group)
                    for case in members:
                        self.run_case(case, values)
                finally:
                    self.clean(group)
            except GroupError as error:
                reason, *details = str(error).splitlines()
                self.fail(group, [reason], details[:20])

    def values(self, group: str) -> dict[str, str]:
        return {"root": str(self.config.root), "group": group, "python": sys.executable}

    def prepare(self, group: str) -> dict[str, str]:
        folder = self.config.root / group
        values = self.values(group)
        if (self.config.build or self.config.vars) and not folder.is_dir():
            raise GroupError(f"there is no folder {folder}")

        if self.config.build:
            result = shell(expand_shell(self.config.build, values), folder)
            if result.returncode:
                raise GroupError("build failed\n" + result.stdout.decode("utf-8", "replace"))

        for name, command in self.config.vars.items():
            result = shell(expand_shell(command, values), folder)
            value = to_text(result.stdout).strip()
            if result.returncode or not value:
                raise GroupError(f"the command for {{{name}}} gave nothing\n{value}")
            values[name] = value

        return values

    def clean(self, group: str) -> None:
        folder = self.config.root / group
        if self.config.clean and folder.is_dir():
            shell(expand_shell(self.config.clean, self.values(group)), folder)

    def run_case(self, case: Case, values: dict[str, str]) -> None:
        with tempfile.TemporaryDirectory(prefix="golden-run-") as temporary:
            work = Path(temporary).resolve()
            outcome = self.normalise(case, self.start(case, work, {**values, "name": case.name}))
            if self.update:
                self.record(case, outcome, work)
            else:
                self.compare(case, outcome, work)

    def start(self, case: Case, work: Path, values: dict[str, str]) -> Outcome:
        command: list[str] = []
        for word in self.config.command:
            command += case.args if word == "{args}" else [expand(word, values)]

        stdin = None
        if case.folder:
            if (case.folder / "files").is_dir():
                shutil.copytree(case.folder / "files", work, dirs_exist_ok=True)
            if (case.folder / "stdin").is_file():
                stdin = case.folder / "stdin"

        env = {**os.environ, **{key: expand(value, values) for key, value in self.config.env.items()}}
        cwd = self.config.root / case.group if self.config.in_group else work

        return execute(command, cwd, env, stdin, self.config.timeout)

    def normalise(self, case: Case, outcome: Outcome) -> Outcome:
        stdout, stderr = to_text(outcome.stdout), to_text(outcome.stderr)
        problem = outcome.problem
        if not problem and self.config.refuse and self.config.refuse.search(stderr):
            problem = f"stderr matches {self.config.refuse.pattern}"

        for rule in self.config.stdout_rules:
            stdout = rule(stdout)
        for rule in self.config.stderr_rules:
            stderr = rule(stderr)

        output = to_bytes(stdout)
        if case.folder and (case.folder / "filter").is_file():
            sed = subprocess.run(["sed", "-f", str(case.folder / "filter")], input=output, capture_output=True)
            output = sed.stdout
            if sed.returncode:
                problem = problem or f"the filter does not work: {to_text(sed.stderr).strip()}"

        if case.folder is None and outcome.status:
            output += f"[exit {outcome.status}]\n".encode()

        return Outcome(output, b"" if self.config.ignore_stderr else to_bytes(stderr), outcome.status, problem)

    def variant_of(self, path: Path) -> Path:
        return path.with_name(f"{path.name}.{self.config.variant}") if self.config.variant else path

    def compare(self, case: Case, outcome: Outcome, work: Path) -> None:
        reasons = [outcome.problem] if outcome.problem else []
        details: list[str] = []
        recorded = self.variant_of(case.stdout)
        if not recorded.is_file():
            recorded = case.stdout

        def check(name: str, want: bytes, got: bytes) -> None:
            if want != got:
                reasons.append(f"{name} differs")
                details.extend(show_diff(name, want, got))

        if not recorded.is_file():
            reasons.append("not recorded yet, use --update")
        elif not outcome.problem or outcome.stdout:
            check("stdout", recorded.read_bytes(), outcome.stdout)

        want_stderr = case.folder / "stderr.expected" if case.folder else None
        if not self.config.ignore_stderr:
            check("stderr", want_stderr.read_bytes() if want_stderr and want_stderr.is_file() else b"", outcome.stderr)

        if case.folder and not outcome.problem:
            status_file = case.folder / "status"
            want_status = status_file.read_text().strip() if status_file.is_file() else "0"
            if want_status != str(outcome.status):
                reasons.append(f"exit {outcome.status}, want {want_status}")

        for name, want in self.produced(case):
            made = work / name
            if not made.is_file():
                reasons.append(f"{name} was not written")
            elif made.read_bytes() != want.read_bytes():
                reasons.append(f"{name} differs")

        if reasons:
            self.fail(case.label, reasons, details)
        else:
            self.passed += 1
            print(f"ok    {case.label}")

    def produced(self, case: Case) -> list[tuple[str, Path]]:
        folder = case.folder / "produces" if case.folder else None
        if folder is None or not folder.is_dir():
            return []

        return [(path.relative_to(folder).as_posix(), path) for path in sorted(folder.rglob("*")) if path.is_file()]

    def record(self, case: Case, outcome: Outcome, work: Path) -> None:
        problem = outcome.problem
        if not problem and case.folder is None and outcome.stderr:
            problem = "a table has nowhere to keep stderr; fix it or set stderr = ignore"
        missing = [name for name, _ in self.produced(case) if not (work / name).is_file()]
        if not problem and missing:
            problem = f"{', '.join(missing)} was not written"
        if problem:
            self.fail(case.label, [f"not recorded: {problem}"], show_diff("stderr", b"", outcome.stderr))
            return

        variant = self.variant_of(case.stdout)
        if variant == case.stdout or not case.stdout.is_file():
            changed = [write_if_changed(case.stdout, outcome.stdout)]
        else:
            same = case.stdout.read_bytes() == outcome.stdout
            changed = [write_if_changed(variant, None if same else outcome.stdout)]

        if case.folder:
            if not self.config.ignore_stderr:
                changed.append(write_if_changed(case.folder / "stderr.expected", outcome.stderr or None))
            status = f"{outcome.status}\n".encode() if outcome.status else None
            changed.append(write_if_changed(case.folder / "status", status))
            changed += [write_if_changed(path, (work / name).read_bytes()) for name, path in self.produced(case)]

        self.passed += 1
        print(f"{'recorded ' if any(changed) else 'unchanged'} {case.label}")


class Options(argparse.Namespace):
    names: list[str]
    config: Path
    update: bool
    list: bool


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="golden-run", description="Run programs and compare what they do with a recording."
    )
    parser.add_argument("names", nargs="*", metavar="NAME", help="a group, a case, or group/case (default: everything)")
    parser.add_argument("--update", action="store_true", help="record what the programs do now; review the diff")
    parser.add_argument("--list", action="store_true", help="show the cases and stop")
    parser.add_argument("--config", type=Path, default=Path("golden.cfg"), metavar="FILE", help="default: golden.cfg")
    parser.add_argument("--version", action="version", version=__version__)
    options = parser.parse_args(namespace=Options())

    try:
        config = load_config(options.config)
        cases = find_cases(config, options.names)
        if options.list:
            print("\n".join(case.label for case in cases))
            return 0

        runner = Runner(config, options.update)
        runner.run(cases)
    except SetupError as error:
        print(f"golden-run: {error}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130

    print(f"{runner.passed} {'done' if options.update else 'passed'}, {runner.failed} failed")

    return 1 if runner.failed else 0


if __name__ == "__main__":
    sys.exit(main())
