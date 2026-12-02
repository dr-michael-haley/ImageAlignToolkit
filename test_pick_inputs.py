"""Exercise dialog results and fallback without opening a desktop window."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pick_inputs import browse_folders, choose, dialog_result, facility_drives, open_output_folder


class PickerTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "Windows File Explorer")
    def test_open_output_folder_only_opens_existing_directories(self):
        with tempfile.TemporaryDirectory() as temp, patch("pick_inputs.os.startfile") as launch:
            root = Path(temp)
            output = root / "Exports & results"
            output.mkdir()
            image = output / "merged.ome.tiff"
            image.touch()
            for invalid in (image, root / "not created", Path("relative")):
                with self.assertRaises(ValueError):
                    open_output_folder(invalid)
            launch.assert_not_called()
            self.assertFalse((root / "not created").exists())
            open_output_folder(output)
            launch.assert_called_once_with(str(output), "explore")

    @unittest.skipUnless(sys.platform == "win32", "Windows network mappings")
    def test_facility_drives_check_letters_and_report_disconnected_mappings(self):
        query = "ctypes.windll.mpr.WNetGetConnectionW"
        with patch(query, side_effect=[234, 2250, 1201]) as check:
            drives = facility_drives()
        self.assertEqual(
            [call.args[0] for call in check.call_args_list], ["X:", "H:", "W:"]
        )
        self.assertEqual(
            [d["status"] for d in drives], ["mapped", "unmapped", "disconnected"]
        )
        self.assertEqual(
            [d["name"] for d in drives],
            ["Bioimaging Isilon", "HIVE (downstairs)", "HIVE (upstairs)"],
        )
        with patch(query, side_effect=[0, 1222, 2250]):
            self.assertEqual(
                [d["status"] for d in facility_drives()],
                ["mapped", "unavailable", "unmapped"],
            )

    def test_browsing_and_selecting_workstation_paths(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            folder = root / "Round 2 & Café"
            folder.mkdir()
            (root / "scan.tif").touch()
            initial = browse_folders({"action": "initial", "purpose": "tree"}, root)
            self.assertEqual(
                initial["folders"], [{"name": folder.name, "path": str(folder)}]
            )
            selected = {
                "action": "select",
                "purpose": "scanner",
                "directory": f'"{folder}"',
            }
            self.assertEqual(browse_folders(selected, root), {"directory": str(folder)})
            for invalid in (
                "",
                "relative",
                str(root / "scan.tif"),
                str(root / "missing"),
            ):
                with self.assertRaises(ValueError):
                    browse_folders({**selected, "directory": invalid}, root)
            output = folder / "new output"
            request = {"purpose": "output", "directory": str(output)}
            self.assertEqual(
                browse_folders({**request, "action": "initial"}, root)["listing"],
                str(folder),
            )
            self.assertEqual(
                browse_folders({**request, "action": "select"}, root)["directory"],
                str(output),
            )
            self.assertFalse(output.exists())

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
