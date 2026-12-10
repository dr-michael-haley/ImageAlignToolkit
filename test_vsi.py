"""Network VSI regressions without a scanner dataset or a mapped drive."""

import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np

from readers import open_slide, series_count


class NetworkVsiTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.marker = Path(folder.name) / "scan.vsi"
        self.marker.touch()
        self.sources = []

        def open_file(path):
            source = Mock(path=str(path))
            source.vendor = {
                "records": {
                    "2000[0]": {
                        "2001[1]": {"2005": {"2074": 256}},
                        "2001[12]": {"2005": {"2074": 64}},
                        "2001[2]": {"2005": {}},
                    }
                }
            }
            source.images = []
            for index, stack in enumerate([1, 12, 2]):
                ets = Path("_scan_") / f"stack{stack}" / "frame_t.ets"
                (path.parent / ets).parent.mkdir(parents=True, exist_ok=True)
                (path.parent / ets).touch()
                source.images.append(
                    {
                        "index": index,
                        "name": f"Stack {stack}",
                        "size_x": 9,
                        "size_y": 5,
                        "size_c": 2,
                        "size_z": 1,
                        "size_t": 1,
                        "pixel_type": "uint16",
                        "channels": [{"name": "DAPI"}, {"name": "Cy5"}],
                        "physical_size": {
                            "unit": "µm",
                            "x": 0.51190476,
                            "y": 0.51190476,
                        },
                        "extra": {"stack_id": stack, "ets_file": str(ets)},
                    }
                )
            source.levels.return_value = [
                {"level": 0, "size_x": 9, "size_y": 5},
                {"level": 1, "size_x": 5, "size_y": 3},
            ]
            source.read_plane.side_effect = lambda *, image, c, level, region: np.full(
                region[2:][::-1], 1000 * image + 100 * c + level, np.uint16
            )
            self.sources.append(source)
            return source

        self.fallback = Mock(side_effect=open_file)
        self.enterContext(
            patch.dict(sys.modules, openreadout=SimpleNamespace(File=self.fallback))
        )
        self.enterContext(patch.object(sys, "platform", "win32"))
        self.native = self.enterContext(
            patch(
                "slideio.open_slide",
                side_effect=RuntimeError('canonical: Access is denied.: "frame_t.ets"'),
            )
        )

    def test_main_scene_order_geometry_and_region_reads(self):
        self.assertEqual(series_count(self.marker), 2)
        self.sources[0].close.assert_called_once()
        slide = open_slide(self.marker, 0)
        self.addCleanup(slide.close)
        self.assertEqual(slide.title, "scan.vsi · Stack 2")
        self.assertEqual(slide.names, ["DAPI", "Cy5"])
        self.assertEqual(slide.mpp, (0.511905, 0.511905))
        self.assertEqual(slide.level_dimensions, [(9, 5), (4, 2)])
        pixels = slide.read_native(1, (1, 0, 2, 2), 1)
        np.testing.assert_array_equal(pixels, np.full((2, 2), 2101, np.uint16))
        self.sources[-1].read_plane.assert_called_once_with(
            image=2, c=1, level=1, region=(1, 0, 2, 2)
        )
        self.assertEqual(slide.overview(0, limit=2).shape, (1, 2))

    def test_split_stack_is_not_imported_partially(self):
        split = self.marker.parent / "_scan_" / "stack2" / "frame_t_1.ets"
        split.parent.mkdir(parents=True)
        split.touch()
        with self.assertRaisesRegex(ValueError, "complete VSI stack"):
            series_count(self.marker)
        self.sources[-1].close.assert_called_once()

    def test_native_success_and_other_failures_do_not_switch_decoders(self):
        self.native.side_effect = None
        self.native.return_value.num_scenes = 3
        self.assertEqual(series_count(self.marker), 3)
        self.native.side_effect = RuntimeError("invalid VSI header")
        with self.assertRaisesRegex(ValueError, "invalid VSI header"):
            series_count(self.marker)
        self.fallback.assert_not_called()
