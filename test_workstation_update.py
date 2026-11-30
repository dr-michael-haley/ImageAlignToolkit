"""Exercise workstation upgrades against a local Git remote."""

import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import workstation_update as updater


def git(path, *args):
    return subprocess.run(
        [
            "git",
            "-C",
            str(path),
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            *args,
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.publisher = self.root / "publisher"
        self.installed = self.root / "facility"
        git(self.root, "init", "-b", "main", str(self.publisher))
        self.publish("one")
        git(self.root, "clone", str(self.publisher), str(self.installed))
        replace_root = patch.object(updater, "ROOT", self.installed)
        replace_root.start()
        self.addCleanup(replace_root.stop)

    def publish(self, value):
        (self.publisher / "version.txt").write_text(value)
        git(self.publisher, "add", "version.txt")
        git(self.publisher, "commit", "-m", value)

    def test_pull_between_sessions_preserves_local_files_and_edits(self):
        version = self.installed / "version.txt"
        study = self.installed / "study.json"
        study.write_text("saved experiment")
        self.publish("two")
        with closing(updater.checkout_lock()):
            with self.assertRaisesRegex(RuntimeError, "in use"):
                updater.update()
            self.assertEqual(version.read_text(), "one")
        updater.update_source()
        self.assertEqual(version.read_text(), "two")
        self.assertEqual(study.read_text(), "saved experiment")
        self.publish("three")
        version.write_text("local edit")
        updater.update_source()
        self.assertEqual(version.read_text(), "local edit")
        git(self.installed, "commit", "-am", "local change")
        updater.update_source()
        self.assertEqual(version.read_text(), "local edit")
        git(
            self.installed,
            "remote",
            "set-url",
            "origin",
            str(self.root / "unavailable"),
        )
        updater.update_source()
        self.assertEqual(version.read_text(), "local edit")

    def test_jobs_share_a_revision_and_exclude_updater_in_both_directions(self):
        script = (
            "import workstation_update as u; from pathlib import Path; "
            "import sys; u.ROOT = Path(sys.argv[1]); u.hold_session()"
        )

        def open_session():
            return subprocess.run(
                [sys.executable, "-c", script, str(self.installed)],
                check=False,
                cwd=Path(__file__).parent,
                capture_output=True,
            )

        with closing(updater.checkout_lock()):
            self.assertEqual(open_session().returncode, 0)
            with self.assertRaises(sqlite3.OperationalError):
                updater.checkout_lock(updating=True)
        with closing(updater.checkout_lock(updating=True)):
            self.assertNotEqual(open_session().returncode, 0)
        self.assertEqual(open_session().returncode, 0)

    def test_failed_dependency_update_retries_after_source_is_current(self):
        env = self.installed / ".venv"
        python = env / "Scripts" / "python.exe"
        env.mkdir()
        manifest = self.installed / "requirements.txt"
        manifest.write_text("first")
        with (
            patch.object(updater.shutil, "which", return_value="uv"),
            patch.object(updater.subprocess, "run") as install,
        ):
            updater.sync_environment(python, manifest.name)
            updater.sync_environment(python, manifest.name)
            self.assertEqual(install.call_count, 1)
            manifest.write_text("second")
            install.side_effect = subprocess.CalledProcessError(1, "uv")
            with self.assertRaises(subprocess.CalledProcessError):
                updater.sync_environment(python, manifest.name)
            install.side_effect = None
            updater.sync_environment(python, manifest.name)
            self.assertEqual(install.call_count, 3)

    def test_start_during_session_reopens_it_without_an_update(self):
        with (
            patch.object(
                updater,
                "urlopen",
                side_effect=lambda *a, **k: BytesIO(
                    b"<title>ImageAlignToolkit</title>"
                ),
            ),
            patch.object(updater, "update") as update,
            patch.object(updater.webbrowser, "open") as browser,
            patch.object(updater.sys, "argv", ["workstation_update.py"]),
        ):
            self.assertEqual(updater.main(), 0)
            browser.assert_called_once_with(updater.WORKSTATION)
            update.assert_not_called()


class ValisSetupTests(unittest.TestCase):
    def test_bootstrap_from_workstation_python_then_reuse_worker(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(updater, "ROOT", Path(directory)),
            patch.object(updater.shutil, "which", return_value=None),
            patch.object(updater.sys, "version_info", (3, 12)),
            patch.object(updater.subprocess, "run") as run,
            patch.object(updater, "sync_environment") as sync,
        ):
            run.return_value.returncode = 0
            worker = Path(directory) / ".venv-valis" / updater.VENV_PYTHON
            check = [str(worker), str(Path(directory) / "valis_worker.py"), "--check"]
            updater.setup_valis()
            commands = [call.args[0] for call in run.call_args_list]
            temp = Path(commands[0][-1])
            self.assertEqual(commands[0], [sys.executable, "-m", "venv", str(temp)])
            self.assertEqual(
                commands[1],
                [str(temp / updater.VENV_PYTHON), "-m", "pip", "install", "uv"],
            )
            uv = sync.call_args.kwargs["uv"]
            self.assertTrue(Path(uv).is_relative_to(temp))
            self.assertEqual(
                commands[2],
                [
                    uv,
                    "run",
                    "--no-project",
                    "--python",
                    "3.11",
                    "python",
                    "-m",
                    "venv",
                    str(worker.parent.parent),
                ],
            )
            self.assertEqual(commands[-1], check)
            self.assertFalse(temp.exists())

            worker.parent.mkdir(parents=True)
            worker.touch()
            run.reset_mock()
            sync.reset_mock()
            updater.setup_valis()
            self.assertEqual(len(run.call_args_list), 2)
            sync.assert_called_once_with(worker, "requirements-valis.txt", uv=None)
            run.assert_called_with(check, check=True)


if __name__ == "__main__":
    unittest.main()
