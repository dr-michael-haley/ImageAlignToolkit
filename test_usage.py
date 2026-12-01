"""Regression checks for attribution, run accounting and reporting failures."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import usage
from register import start_run_usage


class UsageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.enterContext(patch("usage.usage_directory", return_value=self.root))

    def test_partial_run_checkpoints_and_operator_summary(self):
        usage.store(usage.record("session", "Ali"))
        usage.store(usage.record("preview", "ALI", status="failed"))
        run = usage.RunUsage("Ali", {"landmarks": 1, "valis-auto": 2})
        jobs = [
            {"status": "complete", "alignments": 1},
            {"status": "failed", "alignments": 2},
        ]
        run.checkpoint({"status": "running", "jobs": jobs})
        totals, _ = usage.summarize(self.root)
        self.assertEqual((totals["Unfinished"], totals["Alignments completed"]), (1, 1))
        for _ in range(2):
            run.checkpoint({"status": "partial", "jobs": jobs})
        totals, people = usage.summarize(self.root, run.row["started"][:7])
        self.assertEqual(len(people), 1)
        self.assertEqual(
            (totals["Runs"], totals["Partial"], totals["Unfinished"]), (1, 1, 0)
        )
        self.assertEqual(
            (totals["Alignments requested"], totals["Alignments completed"]), (3, 1)
        )
        self.assertEqual(
            (totals["Sessions"], totals["Previews"], totals["Preview failures"]),
            (1, 1, 1),
        )
        self.assertEqual(totals["Automatic VALIS requests"], 2)

    def test_saved_operator_replaced_for_anonymous_rerun(self):
        saved = {
            "operator": "Previous",
            "jobs": [{"operator": "Previous", "targets": []}],
        }
        submitted = usage.attributed_job(saved, "")
        self.assertEqual(
            (submitted["operator"], submitted["jobs"][0]["operator"]), ("", "")
        )
        self.assertEqual(saved["jobs"][0]["operator"], "Previous")
        activity = start_run_usage({"operator": "", "targets": [{}]}, None)
        activity.checkpoint({"status": "complete"})
        item = json.loads(next(self.root.glob("*/*.json")).read_text())
        self.assertEqual(
            (item["operator"], item["planned"], item["aligned"]), ("", 1, 1)
        )
        self.assertNotIn("targets", item)

    def test_unwritable_log_does_not_fail_run(self):
        with (
            patch("usage.os.replace", side_effect=PermissionError("read only")),
            patch("sys.stderr"),
        ):
            run = usage.RunUsage("", {"landmarks": 1})
            run.checkpoint({"status": "complete"})
        self.assertEqual(run.row["status"], "complete")
