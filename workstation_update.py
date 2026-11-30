"""Update a facility checkout between sessions and start the local workstation."""

import atexit
import hashlib
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import webbrowser
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
WORKSTATION = "http://127.0.0.1:8765"
VENV_PYTHON = Path("Scripts/python.exe" if os.name == "nt" else "bin/python")


def checkout_lock(*, updating=False):
    """Readers can run together. An update needs exclusive access to this checkout."""
    git_dir = ROOT / ".git"
    if git_dir.is_file():  # Linked Git worktrees have a separate metadata directory.
        link = git_dir.read_text(encoding="utf-8").strip()
        if not link.startswith("gitdir: "):
            raise ValueError("Invalid Git worktree directory.")
        git_dir = ROOT / link.removeprefix("gitdir: ")
    if not git_dir.is_dir():
        return None
    path = git_dir / "imagealign-session.sqlite"
    if not updating and path.exists():
        db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0)
    elif not updating and not os.access(git_dir, os.W_OK):
        return None
    else:
        db = sqlite3.connect(path, timeout=0)
    try:
        db.execute("BEGIN EXCLUSIVE" if updating else "BEGIN")
        db.execute("SELECT count(*) FROM sqlite_master").fetchone()
    except sqlite3.Error:
        db.close()
        raise
    return db


def hold_session():
    try:
        db = checkout_lock()
    except sqlite3.Error as error:
        raise SystemExit(
            f"Could not open this checkout for use. Retry after the update finishes. {error}"
        ) from error
    if db is not None:
        atexit.register(db.close)


def git(*args, timeout=None):
    return subprocess.run(
        ["git", *args],
        check=False,
        cwd=ROOT,
        capture_output=True,
        text=True,
        errors="replace",
        timeout=timeout,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"},
    )


def update_source():
    if not (ROOT / ".git").exists() or not shutil.which("git"):
        print("Starting the installed source copy.")
        return
    branch = git("symbolic-ref", "--short", "-q", "HEAD").stdout.strip()
    upstream = git(
        "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"
    ).stdout.strip()
    if (branch, upstream) != ("main", "origin/main"):
        print(
            "Automatic updates apply to main tracking origin/main. Starting the current revision."
        )
        return
    status = git("status", "--porcelain", "--untracked-files=no")
    if status.returncode or status.stdout:
        print(
            "The checkout has local changes or is unavailable for update. Starting the current revision."
        )
        return
    print("Checking origin/main for updates...", flush=True)
    try:
        fetched = git(
            "fetch", "--quiet", "--no-tags", "origin", "refs/heads/main", timeout=30
        )
    except subprocess.TimeoutExpired:
        print("Update check timed out. Starting the installed revision.")
        return
    if fetched.returncode:
        print(
            "Could not fetch origin/main. Starting the installed revision. Check Git access to update."
        )
        return
    if git("merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD").returncode:
        print("This checkout contains local commits. Starting the current revision.")
        return
    merged = git("merge", "--ff-only", "--no-overwrite-ignore", "FETCH_HEAD")
    if merged.returncode:
        raise RuntimeError(merged.stderr.strip() or "Git could not apply the update.")
    print(
        "ImageAlignToolkit main at",
        git("rev-parse", "--short", "HEAD").stdout.strip(),
        flush=True,
    )


def sync_environment(python, requirements, *, uv=None):
    manifest = ROOT / requirements
    fingerprint = hashlib.sha256(manifest.read_bytes()).hexdigest()
    stamp = python.parent.parent / ".imagealign-requirements.sha256"
    if stamp.is_file() and stamp.read_text().strip() == fingerprint:
        return
    print(f"Checking {requirements} for {python.parent.parent.name}...", flush=True)
    stamp.unlink(missing_ok=True)
    uv = uv or shutil.which("uv")
    if (
        not uv
        and subprocess.run(
            [str(python), "-m", "pip", "--version"], capture_output=True, check=False
        ).returncode
    ):
        subprocess.run([str(python), "-m", "ensurepip"], check=True)
    installer = (
        [uv, "pip", "install", "--python", str(python)]
        if uv
        else [str(python), "-m", "pip", "install"]
    )
    subprocess.run([*installer, "-r", str(manifest)], cwd=ROOT, check=True)
    stamp.write_text(fingerprint + "\n")


def setup_valis():
    folder = ROOT / ".venv-valis"
    worker = folder / VENV_PYTHON
    uv = shutil.which("uv")
    with tempfile.TemporaryDirectory(prefix="imagealign-valis-") as temp:
        if not worker.is_file():
            native_worker = sys.version_info[:2] == (3, 11) and sys.maxsize > 2**32
            if not uv and not native_worker:
                print(
                    "Preparing a temporary copy of uv to obtain Python 3.11 for VALIS...",
                    flush=True,
                )
                subprocess.run([sys.executable, "-m", "venv", temp], check=True)
                bootstrap = Path(temp) / VENV_PYTHON
                subprocess.run(
                    [str(bootstrap), "-m", "pip", "install", "uv"], check=True
                )
                uv = str(bootstrap.with_name("uv.exe" if os.name == "nt" else "uv"))
            interpreter = (
                [sys.executable]
                if native_worker
                else [uv, "run", "--no-project", "--python", "3.11", "python"]
            )
            subprocess.run([*interpreter, "-m", "venv", str(folder)], check=True)
        if subprocess.run(
            [
                str(worker),
                "-c",
                "import sys; sys.exit(sys.version_info[:2] != (3, 11) or sys.maxsize <= 2**32)",
            ],
            check=False,
        ).returncode:
            raise RuntimeError(
                "The existing .venv-valis needs a working 64-bit Python 3.11. "
                "Close VALIS jobs, rename that folder as a backup and run setup again."
            )
        sync_environment(worker, "requirements-valis.txt", uv=uv)
    print("Checking VALIS against a known image displacement...", flush=True)
    subprocess.run([str(worker), str(ROOT / "valis_worker.py"), "--check"], check=True)


def update():
    try:
        db = checkout_lock(updating=True)
    except sqlite3.Error as error:
        raise RuntimeError(
            f"This checkout is in use or unavailable for update. Close its sessions and retry. {error}"
        ) from error
    try:
        update_source()
        sync_environment(ROOT / ".venv" / VENV_PYTHON, "requirements.txt")
        optional = ROOT / ".venv-valis" / VENV_PYTHON
        if optional.is_file():
            sync_environment(optional, "requirements-valis.txt")
    finally:
        if db is not None:
            db.close()


def main():
    if sys.argv[1:] == ["--setup-valis"]:
        setup_valis()
        return 0
    update_only = sys.argv[1:] == ["--update-only"]
    if sys.argv[1:] and not update_only:
        raise SystemExit("Usage: workstation_update.py [--update-only | --setup-valis]")
    if update_only:
        update()
        return 0
    try:
        with urlopen(WORKSTATION, timeout=2) as response:
            existing = b"<title>ImageAlignToolkit</title>" in response.read(4096)
    except (URLError, OSError):
        existing = False
    if existing:
        print(
            "Opening the running workstation. Updates are checked after the session closes."
        )
        webbrowser.open(WORKSTATION)
        return 0
    update()
    return subprocess.call(
        [str(ROOT / ".venv" / VENV_PYTHON), str(ROOT / "register.py"), "workstation"],
        cwd=ROOT,
    )


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"Workstation setup failed: {error}")
