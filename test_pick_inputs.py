"""Exercise dialog results and fallback without opening a desktop window."""

import json
import subprocess
import sys
import unittest
from unittest.mock import patch

from pick_inputs import choose, dialog_result


class PickerTests(unittest.TestCase):
    def test_file_selection_preserves_unicode_and_multiple_paths(self):
        paths = ["C:/Study & scans/Café.tif", "C:/Study & scans/round 2.vsi"]
        reply = subprocess.CompletedProcess(
            [], 0, stdout=json.dumps(paths, ensure_ascii=False)
        )
        with patch("pick_inputs.subprocess.run", return_value=reply):
            self.assertEqual(dialog_result(["picker"]), paths)

    @unittest.skipUnless(sys.platform == "win32", "Windows desktop dialogs")
    def test_cancelling_native_dialog_does_not_open_tk(self):
        with patch("pick_inputs.dialog_result", return_value=[]) as dialog:
            self.assertEqual(choose("scanner", "C:/Study"), [])
            dialog.assert_called_once()

    @unittest.skipUnless(sys.platform == "win32", "Windows desktop dialogs")
    def test_fallback_and_failure_reasons(self):
        folder = "C:/Study & scans"
        with patch(
            "pick_inputs.dialog_result", side_effect=[OSError("unavailable"), [folder]]
        ) as dialog:
            self.assertEqual(choose("tree", folder), [folder])
            self.assertEqual(dialog.call_args.args[0][-2:], ["tree", folder])
        with (
            patch(
                "pick_inputs.dialog_result",
                side_effect=[OSError("unavailable"), RuntimeError("Tk missing")],
            ),
            self.assertRaisesRegex(
                RuntimeError, "output path directly.*unavailable.*Tk missing"
            ),
        ):
            choose("output", folder)
