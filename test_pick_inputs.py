"""Exercise dialog results and fallback without opening a desktop window."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pick_inputs import (
    DEFAULT_DRIVE_CONFIG,
    DriveConfigError,
    browse_folders,
    choose,
    dialog_result,
    drive_shortcuts,
    facility_drives,
    open_output_folder,
)


class PickerTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        defaults = root / "storage-drives.json"
        defaults.write_bytes(DEFAULT_DRIVE_CONFIG.read_bytes())
        self.local_config = root / "storage-drives.local.json"
        self.enterContext(patch("pick_inputs.DEFAULT_DRIVE_CONFIG", defaults))

    def test_empty_config_and_restoring_defaults(self):
        self.local_config.write_text("[]", encoding="utf-8")
        self.assertEqual(drive_shortcuts(), {})
        self.local_config.unlink()
        self.assertEqual(list(drive_shortcuts()), ["X:", "H:", "W:"])

    def test_invalid_config_reports_the_file_and_problem(self):
        for contents, problem in [
            ("[", "Expecting"),
            ("{}", "JSON list"),
            ('[{"letter":"R:/images","name":"Data"}]', "drive letter"),
            ('[{"letter":"A","name":" "}]', "display name"),
            ('[{"letter":"A","name":"Slides","type":"other"}]', "type"),
            ('[{"letter":"R:","name":"A"},{"letter":"r","name":"B"}]', "repeats drive R:"),
        ]:
            with self.subTest(contents=contents):
                self.local_config.write_text(contents, encoding="utf-8")
                with self.assertRaisesRegex(
                    DriveConfigError, r"storage-drives\.local\.json.*" + problem
                ):
                    drive_shortcuts()

    @unittest.skipUnless(sys.platform == "win32", "Windows desktop dialogs")
    def test_custom_shortcuts_reach_browser_and_native_pickers(self):
        entries = [
            {"letter": " d ", "name": "Données", "type": "local"},
            {"letter": "s:", "name": "Slides"},
            {"letter": "N:", "name": "Offline"},
        ]
        self.local_config.write_text(
            json.dumps(entries, ensure_ascii=False), encoding="utf-8-sig"
        )
        mapping_codes = {"S:": 0, "N:": 1201}
        with (
            patch(
                "ctypes.windll.mpr.WNetGetConnectionW",
                side_effect=lambda letter, *_: mapping_codes[letter],
            ),
            patch("pick_inputs.os.path.isdir", return_value=True) as is_dir,
            patch("pick_inputs.dialog_result", return_value=[]) as dialog,
        ):
            drives = facility_drives()
            self.assertEqual([d["name"] for d in drives], ["Données", "Slides", "Offline"])
            self.assertEqual([d["status"] for d in drives], ["available", "mapped", "disconnected"])
            is_dir.assert_called_once_with("D:\\")
            for mode in ("files", "scanner", "tree", "output"):
                choose(mode, "C:/")
                self.assertEqual(dialog.call_args.kwargs["env"]["IAT_PICK_DRIVES"], "D:\\;S:\\")
            is_dir.return_value = False
            self.assertEqual(facility_drives()[0]["status"], "unavailable")
            self.local_config.write_text("{", encoding="utf-8")
            choose("tree", "C:/")
            self.assertEqual(dialog.call_args.kwargs["env"]["IAT_PICK_DRIVES"], "")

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
