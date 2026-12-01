"""Cyclic IF folder import, matching direction, chained export and review diagnostics."""

import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
import tifffile

from cycles import import_cycles
from cyclic_matching import project_points
from experiment import EXPERIMENT, ExperimentRun
from project import LINKED_JOB, REGION_JOB, Project
from register import aligned_overview


class CycleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tissue = self.root / "sample"
        self.project = Project(self.root, [])
        self.addCleanup(self.project.close)
        size = (252, 202)
        rng = np.random.default_rng(134)
        self.signal = rng.integers(0, 4096, size[::-1], dtype=np.uint16)
        self.transforms = [
            np.eye(3),
            np.array([[1, 0.015, 8], [-0.015, 1, -2], [0, 0, 1.0]]),
            np.array([[0.995, -0.02, -3], [0.018, 1, 5], [0.00002, 0, 1.0]]),
        ]
        order = ["First", "Middle", "Last"]
        for label, matrix in zip(order, self.transforms):
            folder = self.tissue / label
            folder.mkdir(parents=True)
            plane = cv2.warpPerspective(self.signal, matrix, size)
            tifffile.imwrite(
                folder / "NHS405.tif",
                plane,
                resolution=(20000, 20000),
                resolutionunit="CENTIMETER",
            )
            tifffile.imwrite(
                folder / "Marker.tif",
                plane + 200,
                resolution=(20000, 20000),
                resolutionunit="CENTIMETER",
            )
            tifffile.imwrite(
                folder / "preview merged.tif", np.zeros((30, 30, 3), np.uint8)
            )
        section = import_cycles(self.project, self.tissue, "NHS405", order)[0]
        self.rounds = [self.project.slides[k] for k in section["rounds"]]

        def box(s):
            return [0, 0, s["width"], s["height"]]

        self.job = {
            "schema": REGION_JOB,
            "name": "Sample",
            "sequenceMode": "previous",
            "coordinates": "level-0-pixel-centres",
            "reference": self.rounds[0],
            "referenceBox": box(self.rounds[0]),
            "mergeChannels": True,
            "outputLevels": [0],
            "landmarks": [],
            "targets": [
                {
                    "slide": s,
                    "box": box(s),
                    "method": "spatiomic",
                    "transform": "translation",
                    "interpolation": "linear",
                    "points": [],
                }
                for s in self.rounds[1:]
            ],
        }

    def test_full_resolution_phase_matching_beyond_opencv_coordinate_range(self):
        signal = np.random.default_rng(32).integers(0, 256, (32, 33000), dtype=np.uint8)
        slides = []
        for name, data in [("wide-a", signal), ("wide-b", np.roll(signal, 5, axis=1))]:
            path = self.root / (name + ".tif")
            tifffile.imwrite(path, data)
            ids, warnings = self.project.add_inputs([path])
            self.assertFalse(warnings)
            slides.append(self.project.slides[ids[0]])
        box = [0, 0, signal.shape[1], signal.shape[0]]
        job = dict(
            self.job,
            reference=slides[0],
            referenceBox=box,
            targets=[
                dict(self.job["targets"][0], slide=slides[1], box=box,
                     referenceLevel=0, movingLevel=0)
            ],
        )
        _, plans = self.project.validate(job, preview_stage="phase")
        stats = plans[0][3]
        self.assertEqual(stats["matchingSizesXY"], [box[2:], box[2:]])
        np.testing.assert_allclose(stats["shiftMatchingYX"], [0, -5], atol=0.1)
        self.assertGreater(stats["matchingSSIM"]["final"], 0.99)

    def test_adjacent_landmarks_can_start_after_automatic_registration(self):
        first, second = self.job["targets"]
        job = dict(
            self.job,
            unanchoredLandmarkIds=[3],
            targets=[
                dict(first, points=[{"id": 3, "point": [48, 72]}]),
                dict(second, method="landmarks", points=[{"id": 3, "point": [53, 80]}]),
            ],
        )
        _, plans = self.project.validate(job)
        grid = np.array([[40.0, 60.0], [75.0, 90.0]])
        np.testing.assert_allclose(plans[1][2](grid), plans[0][2](grid) + [5, 8])
        self.assertEqual(plans[1][3]["matchedTo"], first["slide"]["id"])
        with self.assertRaisesRegex(ValueError, "declared landmark"):
            self.project.validate(dict(job, unanchoredLandmarkIds=[]), preflight=True)
        with self.assertRaisesRegex(ValueError, "Landmark IDs"):
            self.project.validate(
                dict(job, unanchoredLandmarkIds=[3, 3]), preflight=True
            )

    def test_linked_channels_reuse_composed_transforms_and_merge_selectively(self):
        anchors, markers = zip(*(s["cycleSources"] for s in self.rounds))

        def linked(i):
            return [{"slide": markers[i], "includeInMerge": i != 1}]

        box = [9, 7, 226, 180]
        job = dict(
            self.job,
            schema=LINKED_JOB,
            reference=anchors[0],
            referenceBox=box,
            referenceLinkedImages=linked(0),
            targets=[
                dict(t, slide=anchors[i], box=box, linkedImages=linked(i))
                for i, t in enumerate(self.job["targets"], 1)
            ],
        )
        progress = []
        with (
            closing(Project(self.tissue)) as fresh,
            patch.object(
                fresh.matcher, "register", wraps=fresh.matcher.register
            ) as matcher,
        ):
            folder = fresh.execute(
                job, self.root / "out", lambda _, p: progress.append(p)
            )
            self.assertEqual(matcher.call_count, 2)
            plans = fresh.plan_exports(dict(job, mergeChannels=False), preflight=True)
            self.assertEqual(len(plans), 6)
            self.assertFalse(any(p.merge_channels for p in plans))
            merged_ids = [
                fresh.resolve_source(s)["id"]
                for s in (anchors[0], markers[0], anchors[1], anchors[2], markers[2])
            ]
        self.assertEqual(progress, sorted(progress))
        self.assertEqual(progress[-1], 1)
        rows = json.loads((folder / "results.json").read_text())
        merged = rows.pop()
        self.assertEqual(
            [c["slide"] for c in merged["channels"]],
            merged_ids,
        )
        for anchor, marker in zip(rows[::2], rows[1::2]):
            self.assertEqual(marker["role"], "linked")
            self.assertEqual(marker["linkedTo"], anchor["slide"])
            self.assertEqual(marker["sourceBox"], box)
            aligned = tifffile.imread(folder / anchor["file"])
            linked_pixels = tifffile.imread(folder / marker["file"])
            self.assertEqual(linked_pixels.shape, (180, 226))
            np.testing.assert_allclose(
                linked_pixels[16:-16, 16:-16].astype(float),
                aligned[16:-16, 16:-16] + 200,
                atol=1,
            )
        np.testing.assert_array_equal(
            tifffile.imread(folder / merged["file"])[-1], linked_pixels
        )
        for entry in (
            {"slide": anchors[0], "includeInMerge": True},
            {"slide": markers[0], "includeInMerge": "yes"},
        ):
            with self.assertRaises(ValueError):
                self.project.plan_exports(
                    dict(job, referenceLinkedImages=[entry]), preflight=True
                )
        key, _ = self.project.add_inputs([self.tissue / "First" / "preview merged.tif"])
        with self.assertRaisesRegex(ValueError, "pixel grid"):
            self.project.plan_exports(
                dict(
                    job,
                    referenceLinkedImages=[
                        {"slide": self.project.slides[key[0]], "includeInMerge": False}
                    ],
                ),
                preflight=True,
            )

    def test_chain_after_reopening_from_individual_files(self):
        self.assertEqual(
            [s["channels"] for s in self.rounds], [["NHS405", "Marker"]] * 3
        )
        with closing(Project(self.tissue)) as fresh:
            events = []
            folder = fresh.execute(
                self.job, self.root / "out", lambda label, f: events.append((label, f))
            )
            self.assertEqual([f for _, f in events], sorted(f for _, f in events))
            self.assertEqual(events[-1][1], 1)
            self.assertIn("round 3/3", events[1][0])
            results = json.loads((folder / "results.json").read_text())
            self.assertEqual(results[2]["matchedTo"], results[1]["slide"])
            q = np.array([[35.0, 55.0], [120.0, 85.0], [194.0, 152.0]])
            for matrix, row in zip(self.transforms[1:], results[1:3]):
                self.assertEqual(row["model"], "homography")
                np.testing.assert_allclose(
                    project_points(np.asarray(row["referenceToMovingCropMatrix"]), q),
                    project_points(matrix, q),
                    atol=0.55,
                )
            with tifffile.TiffFile(folder / "merged.ome.tiff") as tif:
                raw = tif.asarray()
                self.assertEqual(raw.shape, (6, *self.signal.shape))
                self.assertEqual(raw.dtype, np.uint16)
                np.testing.assert_array_equal(raw[0], self.signal)
                for i in (0, 2, 4):
                    np.testing.assert_allclose(
                        raw[i + 1, 18:-18, 18:-18].astype(float)
                        - raw[i, 18:-18, 18:-18],
                        200,
                        atol=1,
                    )
            preview = aligned_overview(fresh, {"job": self.job, "channel": 0})
            self.assertEqual(
                preview["referenceToMovingCropMatrix"],
                results[2]["referenceToMovingCropMatrix"],
            )

    def test_flat_round_to_selected_pyramid_level(self):
        path = self.root / "pyramid.ome.tif"
        h, w = self.signal.shape
        with tifffile.TiffWriter(path, ome=True) as writer:
            writer.write(
                np.zeros((h * 2, w * 2), np.uint16),
                metadata={"axes": "YX", "PhysicalSizeX": 0.25, "PhysicalSizeY": 0.25},
                subifds=1,
            )
            writer.write(self.signal, subfiletype=1)
        ids, warnings = self.project.add_inputs([path])
        self.assertFalse(warnings)
        ref = self.project.slides[ids[0]]
        target = dict(self.job["targets"][0], referenceLevel=1, movingLevel=0)
        doc = dict(
            self.job,
            reference=ref,
            referenceBox=[0, 0, w * 2, h * 2],
            targets=[target],
            outputLevels=[1],
        )
        _, plans = self.project.validate(doc)
        q = np.array([[70.0, 80.0], [260.0, 122.0]])
        np.testing.assert_allclose(
            plans[0][2](q),
            project_points(self.transforms[1], (q + 0.5) / 2 - 0.5),
            atol=0.45,
        )
        dest = self.project.execute(doc, self.root / "out")
        result = tifffile.imread(dest / "merged.ome.tiff")
        self.assertEqual(result.shape, (3, h, w))
        np.testing.assert_array_equal(result[0], self.signal)

    def test_preview_intermediate_stages_do_not_change_final_fits(self):
        from cyclic_matching import _refine

        payload = {"job": self.job, "channel": 0}
        with patch("cyclic_matching._refine", wraps=_refine) as refine:
            coarse = aligned_overview(self.project, dict(payload, stage="phase"))
            # A cumulative intermediate preview runs the complete protocol on the
            # first link and stops after phase correlation on the selected link.
            self.assertEqual(refine.call_count, 1)
            self.assertEqual(coarse["model"], "phase translation")
            self.assertEqual(coarse["matchedTo"], self.rounds[1]["id"])
            self.assertEqual(
                [fit["model"] for fit in coarse["pairFits"]],
                ["homography", "phase translation"],
            )
            final = aligned_overview(self.project, payload)
            self.assertEqual(refine.call_count, 2)
            self.assertEqual(final["model"], "homography")
            self.assertNotEqual(
                coarse["referenceToMovingCropMatrix"],
                final["referenceToMovingCropMatrix"],
            )
        target = dict(
            self.job["targets"][0],
            method="valis-refine",
            points=[{"id": 1, "point": [42, 28]}],
        )
        guided = dict(
            self.job, targets=[target], landmarks=[{"id": 1, "point": [40, 30]}]
        )
        with patch.object(self.project.matcher, "register", side_effect=AssertionError):
            manual = aligned_overview(
                self.project, dict(payload, job=guided, stage="landmarks")
            )
            self.assertAlmostEqual(manual["rmsMovingPixels"], 0.0)
        with self.assertRaisesRegex(ValueError, "does not belong"):
            aligned_overview(self.project, dict(payload, stage="landmarks"))

    def test_translation_fallback_and_incomplete_round(self):
        with patch(
            "cyclic_matching._refine", side_effect=ValueError("Too few SIFT features")
        ):
            _, plans = self.project.validate(dict(self.job, sequenceMode="reference"))
        self.assertTrue(
            all(
                stats["needsReview"] and stats["model"] == "translation fallback"
                for _, _, _, stats in plans
            )
        )
        with self.assertRaisesRegex(ValueError, "Missing rounds"):
            import_cycles(self.project, self.tissue, "NHS405", ["First", "Missing"])
        experiment = ExperimentRun(
            self.project,
            {
                "schema": EXPERIMENT,
                "name": "Review test",
                "jobs": [dict(self.job, id="test", sequenceMode="reference")],
            },
            self.root / "reviews",
        )
        experiment.prepare()
        row = experiment.execute()["jobs"][0]
        self.assertEqual(row["status"], "complete")
        self.assertTrue(all("SIFT" in reason for reason in row["review"]))
