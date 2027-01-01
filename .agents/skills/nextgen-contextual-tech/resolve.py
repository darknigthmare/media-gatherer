"""Resolve a validated central skill snapshot without executing downloaded code."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.request import Request, urlopen

REPO = "darknigthmare/Skills-NextGenContextualTech"
REMOTE = "https://github.com/" + REPO + ".git"
NAME = "nextgen-contextual-tech"
CACHE = Path.home() / ".cache" / NAME
RUNS = ("https://api.github.com/repos/" + REPO +
        "/actions/workflows/validate.yml/runs?branch=main&event=push&status=success&per_page=10")
REQUIRED = {"SKILL.md", "assets/technology-registry.json", "scripts/report.py"}
LIMIT = 16 * 1024 * 1024


def revision(value):
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{40}", value):
        raise ValueError("Invalid commit identifier")
    return value


def choose(runs):
    for run in sorted(runs, key=lambda row: row["run_number"], reverse=True):
        if (run.get("event") == "push" and run.get("head_branch") == "main"
                and run.get("conclusion") == "success" and run.get("status") == "completed"
                and run.get("path") == ".github/workflows/validate.yml"
                and (run.get("head_repository") or {}).get("full_name") == REPO):
            return revision(run["head_sha"])
    raise ValueError("No matching successful validation run")


def latest():
    req = Request(RUNS, headers={"Accept": "application/vnd.github+json",
                                 "User-Agent": "nextgen-skill-resolver"})
    with urlopen(req, timeout=12) as res:
        return choose(json.loads(res.read(2_000_000))["workflow_runs"])


def git(repo, *args):
    env = {k:v for k,v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_REPLACE_OBJECTS="1", GIT_CONFIG_NOSYSTEM="1",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL="https")
    return subprocess.run(["git", "-c", "core.hooksPath=" + os.devnull, *args],
                          cwd=repo, env=env, check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, timeout=75).stdout


def export(repo, sha, dest):
    """Read blobs only. No symlinks, submodules, filters, hooks or checkout."""
    prefix = NAME + "/"
    rows = git(repo, "ls-tree", "-rlz", revision(sha), "--", NAME).split(b"\x00")
    total = 0
    if len(rows) > 1025:
        raise ValueError("Too many files")
    for row in filter(None, rows):
        meta, name = row.decode("utf-8").split("\t", 1)
        mode, kind, oid, size = meta.split()
        if (not name.startswith(prefix) or mode not in {"100644", "100755"} or kind != "blob"
                or any(not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", part)
                       for part in name.split("/"))):
            raise ValueError("Unsupported Git entry")
        total += int(size)
        if total > LIMIT:
            raise ValueError("Skill exceeds size limit")
        path = dest / name[len(prefix):]
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(git(repo, "cat-file", "blob", revision(oid)))


def inventory(root):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Invalid skill directory")
    result, total = {}, 0
    for p in root.rglob("*"):
        if p.is_symlink():
            raise ValueError("Symlink in cache")
        if p.is_dir():
            continue
        if not p.is_file():
            raise ValueError("Invalid cache entry")
        total += p.stat().st_size
        if total > LIMIT or len(result) >= 1024:
            raise ValueError("Cache limits exceeded")
        result[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    if not REQUIRED.issubset(result):
        raise ValueError("Incomplete snapshot")
    return result


def checked(cache, item):
    folder = cache / revision(item["sha"])
    if folder.is_symlink() or inventory(folder / NAME) != item["files"]:
        raise ValueError("Cache integrity mismatch")
    return folder / NAME


def download(cache, sha):
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        temp = Path(tmp)
        git(temp, "init", "--bare", "--template=", "repo")
        repo = temp / "repo"
        git(repo, "-c", "fetch.fsckObjects=true", "fetch", "--no-tags", "--depth=1", REMOTE, revision(sha))
        if git(repo, "rev-parse", "FETCH_HEAD").decode().strip() != sha:
            raise ValueError("Unexpected upstream revision")
        stage = temp / "snapshot"
        export(repo, sha, stage / NAME)
        item = {"sha": sha, "files": inventory(stage / NAME)}
        target = cache / sha
        if target.is_symlink():
            raise ValueError("Unsafe target")
        if not target.exists():
            stage.rename(target)
        checked(cache, item)
        return item


def resolve(cache, offline=False, rollback=False, pin=None):
    if cache.is_symlink():
        raise ValueError("Use a private cache directory")
    cache.mkdir(parents=True, mode=0o700, exist_ok=True)
    index = cache / "versions.json"
    if index.is_symlink():
        raise ValueError("Invalid cache index")
    history = json.loads(index.read_text(encoding="utf-8")) if index.exists() else []
    if not isinstance(history, list):
        raise ValueError("Invalid cache history")
    warnings = []
    selected = None
    if pin:
        revision(pin)
    if not offline and not rollback:
        try:
            sha = pin or latest()
            selected = next((e for e in history if e["sha"] == sha), None)
            if selected is None:
                selected = download(cache, sha)
            checked(cache, selected)
        except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as err:
            if pin:
                raise
            selected = None
            warnings.append("Remote unavailable or invalid: " + type(err).__name__)
    if selected is None:
        for item in history[1:] if rollback else history:
            try:
                if pin and item["sha"] != pin:
                    continue
                checked(cache, item)
                selected = item
                break
            except (OSError, KeyError, ValueError, TypeError):
                warnings.append("Ignored a damaged cache entry")
    if not selected:
        raise ValueError("No verified cache available for this selection")
    path = checked(cache, selected)
    if not offline and (not history or selected != history[0]):
        history = [selected] + [e for e in history if e["sha"] != selected["sha"]]
        with tempfile.NamedTemporaryFile(mode="w", dir=cache, delete=False, encoding="utf-8") as f:
            json.dump(history[:8], f)
        os.replace(f.name, index)
    return {"commit": selected["sha"], "skill": str(path / "SKILL.md"),
            "mode": "rollback" if rollback else "cache" if offline or warnings else "pin" if pin else "validated",
            "warnings": warnings}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--offline", action="store_true")
    mode.add_argument("--rollback", action="store_true")
    mode.add_argument("--pin", help="explicitly reviewed full commit, bypasses CI selection")
    parser.add_argument("--cache", type=Path, default=CACHE)
    options = parser.parse_args()
    try:
        print(json.dumps(resolve(options.cache, options.offline, options.rollback, options.pin), indent=2))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        parser.error(str(error))
