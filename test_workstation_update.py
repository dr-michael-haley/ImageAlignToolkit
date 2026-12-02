"""Exercise workstation upgrades against a local Git remote."""

import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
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

    def test_start_during_session_launches_another_worker_and_defers_updates(self):
        first_session = updater.checkout_lock()
        self.addCleanup(first_session.close)

        def run_worker(args, cwd):
            first_session.close()
            self.assertEqual(cwd, self.installed)
            self.assertEqual(
                args,
                [
                    str(self.installed / ".venv" / updater.VENV_PYTHON),
                    str(self.installed / "register.py"),
                    "workstation",
                ],
            )
            with closing(updater.checkout_lock()):
                pass
            with self.assertRaisesRegex(RuntimeError, "in use"):
                updater.update()
            return 0

        with (
            patch.object(updater, "update_installation") as update,
            patch.object(updater.subprocess, "call", side_effect=run_worker) as worker,
            patch.object(updater.sys, "argv", ["workstation_update.py"]),
        ):
            with patch.object(updater.sys, "argv", ["workstation_update.py", "--setup-valis"]):
                with self.assertRaisesRegex(RuntimeError, "in use"):
                    updater.main()
            self.assertEqual(updater.main(), 0)
            worker.assert_called_once()
            update.assert_not_called()

    def test_simultaneous_start_waits_for_maintenance_then_locks_the_child_launch(self):
        maintenance = updater.checkout_lock(updating=True)
        self.addCleanup(maintenance.close)

        def update_installation():
            with self.assertRaises(sqlite3.OperationalError):
                updater.checkout_lock()

        def run_worker(*args, **kwargs):
            with closing(updater.checkout_lock()):
                pass
            with self.assertRaises(sqlite3.OperationalError):
                updater.checkout_lock(updating=True)
            return 0

        with (
            patch.object(updater.time, "sleep", side_effect=lambda _: maintenance.close()) as wait,
            patch.object(updater, "update_installation", side_effect=update_installation) as update,
            patch.object(updater.subprocess, "call", side_effect=run_worker) as worker,
        ):
            self.assertEqual(updater.launch(), 0)
            wait.assert_called_once()
            update.assert_called_once()
            worker.assert_called_once()
        with closing(updater.checkout_lock(updating=True)):
            pass

    def test_read_only_client_starts_with_a_shared_lock(self):
        with closing(updater.checkout_lock()):
            pass
        with (
            patch.object(Path, "open", side_effect=PermissionError),
            patch.object(updater, "update_installation") as update,
            patch.object(updater.subprocess, "call", return_value=0) as worker,
        ):
            self.assertEqual(updater.launch(), 0)
            update.assert_not_called()
            worker.assert_called_once()

    def test_corrupt_lock_database_does_not_start_an_unguarded_worker(self):
        (self.installed / ".git" / "imagealign-session.sqlite").write_bytes(b"invalid database")
        with patch.object(updater.subprocess, "call") as worker:
            with self.assertRaises(sqlite3.DatabaseError):
                updater.launch()
            worker.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows desktop shortcut")
    def test_windows_launcher_returns_failure_for_busy_maintenance(self):
        for name in ("Start-ImageAlignToolkit.cmd", "workstation_update.py"):
            shutil.copy2(Path(__file__).with_name(name), self.installed / name)
        subprocess.run(
            [sys.executable, "-m", "venv", "--without-pip", str(self.installed / ".venv")],
            check=True,
        )
        with closing(updater.checkout_lock()):
            result = subprocess.run(
                [os.environ["COMSPEC"], "/d", "/c", "Start-ImageAlignToolkit.cmd", "--update-only"],
                cwd=self.installed, capture_output=True, text=True, timeout=15,
            )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("checkout is in use", result.stderr)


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
