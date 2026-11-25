"""Run with python -m unittest -v test_registration from ImageAlignToolkit."""

import base64
import io
import json
import os
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from typing import ClassVar
from unittest.mock import patch
from xml.etree import ElementTree

import numpy as np
import tifffile
from PIL import Image

from display import histogram, render_layers
from experiment import EXPERIMENT, ExperimentRun
from project import BATCH, JOB, REGION_JOB, Project, publish_path
from readers import mirax_filters
from register import aligned_overview, render_display
from registration import fit


class TransformTests(unittest.TestCase):
    slide: ClassVar[dict] = {"width": 1000, "height": 800}
    points = np.array(
        [
            [80, 70],
            [570, 50],
            [70, 500],
            [630, 400],
            [310, 280],
            [210, 190],
            [395, 180],
            [355, 440],
        ]
    )

    def mapping(self, model, values):
        pairs = [{"reference": p, "moving": q} for p, q in zip(self.points, values)]
        return fit(model, pairs, self.slide, self.slide)

    def test_transform_directions(self):
        angle = 0.18
        rotation = np.array(
            [[np.cos(angle), np.sin(angle)], [-np.sin(angle), np.cos(angle)]]
        )
        for model, matrix in (
            ("translation", np.eye(2)),
            ("rigid", rotation),
            ("similarity", 1.2 * rotation),
            ("affine", [[1.1, 0.12], [-0.05, 0.95]]),
        ):
            with self.subTest(model=model):
                transformed = self.points @ matrix + [55, 33]
                np.testing.assert_allclose(
                    self.mapping(model, transformed)(self.points),
                    transformed,
                    atol=1e-7,
                )

    def test_nonlinear_models_fit_local_displacement_between_landmarks(self):
        deformed = self.points.copy()
        deformed[4] += [30, -19]
        linear_err = np.linalg.norm(
            self.mapping("affine", deformed)(self.points) - deformed
        )
        for model in ("bspline", "tps"):
            mapping = self.mapping(model, deformed)
            self.assertLess(
                np.linalg.norm(mapping(self.points) - deformed), linear_err / 2
            )
            # Continuous local deformation at a location outside the training set.
            np.testing.assert_allclose(
                mapping(self.points[4:5] + 0.01), mapping(self.points[4:5]), atol=0.1
            )

    def test_invalid_geometry(self):
        for fixed in (
            [[1, 1], [2, 2], [3, 3]],
            [[1, 2], [1, 2], [2, 8]],
            [[-1, 2], [2, 8], [8, 2]],
        ):
            with self.assertRaises(ValueError):
                fit(
                    "tps",
                    [{"reference": p, "moving": p} for p in fixed],
                    self.slide,
                    self.slide,
                )


class PyramidTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        inputs = root / "slides"
        inputs.mkdir()
        self.output = root / "exports"
        self.height, self.width = 263, 377
        y, x = np.mgrid[: self.height, : self.width]
        self.pixels = np.uint16(np.stack([x + 3 * y, 2 * x + y + 901]))
        for name, spacing in (("fixed", 0.36), ("moving", 0.25), ("third", 0.25)):
            with tifffile.TiffWriter(inputs / f"{name}.ome.tif", ome=True) as writer:
                opts = {"tile": (64, 64), "photometric": "minisblack"}
                writer.write(
                    self.pixels,
                    subifds=1,
                    metadata={
                        "axes": "CYX",
                        "PhysicalSizeX": spacing,
                        "PhysicalSizeY": spacing * 2,
                        "Channel": {"Name": ["DAPI", "CD3"]},
                    },
                    **opts,
                )
                writer.write(self.pixels[:, ::2, ::2], subfiletype=1, **opts)
        self.project = Project(inputs)
        self.addCleanup(self.project.close)
        self.assertEqual(self.project.warnings, [])
        fixed, moving, third = self.project.slides.values()
        landmarks = [{"id": 1, "point": [12, 20]}]
        self.job = {
            "schema": JOB,
            "coordinates": "level-0-pixel-centres",
            "reference": fixed,
            "landmarks": landmarks,
            "targets": [
                {
                    "slide": moving,
                    "transform": "translation",
                    "interpolation": "nearest",
                    "points": [{"id": 1, "point": [15, 22]}],
                },
                {
                    "slide": third,
                    "transform": "translation",
                    "interpolation": "linear",
                    "points": landmarks,
                },
            ],
        }

    def test_multi_slide_pyramid_and_portable_preview(self):
        doc = self.project.manifest(portable=True)
        self.assertEqual(len(doc["slides"][0]["previews"]), 2)
        preview = aligned_overview(
            self.project,
            {"job": dict(self.job, targets=self.job["targets"][:1]), "channel": 1},
        )
        self.assertAlmostEqual(preview["rmsMovingPixels"], 0)
        out = self.project.execute(self.job, self.output)
        self.assertEqual(json.loads((out / "job.json").read_text()), self.job)
        results = json.loads((out / "results.json").read_text())
        self.assertEqual(len(results), 2)
        with tifffile.TiffFile(out / results[0]["file"]) as t:
            expected = np.zeros_like(self.pixels)
            expected[:, :-2, :-3] = self.pixels[:, 2:, 3:]
            np.testing.assert_array_equal(t.asarray(), expected)
            np.testing.assert_array_equal(
                t.series[0].levels[1].asarray(), expected[:, ::2, ::2]
            )
            self.assertTrue(t.is_bigtiff and t.is_ome and t.pages[0].is_tiled)
            metadata = ElementTree.fromstring(t.ome_metadata).find(".//{*}Pixels")
            self.assertAlmostEqual(float(metadata.get("PhysicalSizeX")), 0.36)
            self.assertAlmostEqual(float(metadata.get("PhysicalSizeY")), 0.72)
            self.assertEqual(
                [c.get("Name") for c in metadata.findall("{*}Channel")], ["DAPI", "CD3"]
            )
        with tifffile.TiffFile(out / results[1]["file"]) as t:
            np.testing.assert_array_equal(t.asarray(), self.pixels)
            level = t.series[0].levels[1].asarray()
            self.assertEqual(level.shape, (2, 132, 189))
            np.testing.assert_array_equal(level[:, -1, -1], self.pixels[:, -1, -1])

    def test_source_mismatch_and_failure_cleanup(self):
        invalid = dict(self.job, reference=dict(self.job["reference"], width=123))
        with self.assertRaisesRegex(ValueError, "changed"):
            self.project.execute(invalid, self.output)
        with (
            patch("project.write_pyramid", side_effect=OSError("disk full")),
            self.assertRaisesRegex(OSError, "disk full"),
        ):
            self.project.execute(self.job, self.output)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_publication_retries_transient_windows_locks(self):
        busy = PermissionError("Temporary sharing lock")
        busy.winerror = 5
        with (
            patch("project.os.rename", side_effect=[busy, None]) as rename,
            patch("project.time.sleep") as sleep,
        ):
            publish_path("staging", "section")
            self.assertEqual(rename.call_count, 2)
            sleep.assert_called_once()
        with (
            patch("project.os.replace", side_effect=PermissionError("No write access")),
            patch("project.time.sleep") as sleep,
            self.assertRaisesRegex(PermissionError, "No write access"),
        ):
            publish_path("run.tmp", "run.json", replace=True)
        sleep.assert_not_called()

    def test_merged_crop_includes_every_source_and_pyramid_level(self):
        external = Path(self.tmp.name) / "external"
        external.mkdir()
        path = external / "fixed.ome.tif"
        rgb = np.moveaxis(
            np.uint8([self.pixels[0], self.pixels[1], self.pixels[0] // 3]), 0, 2
        )
        tifffile.imwrite(
            path,
            rgb,
            photometric="rgb",
            metadata={"axes": "YXS", "PhysicalSizeX": 0.41, "PhysicalSizeY": 0.42},
        )
        keys, warnings = self.project.add_inputs([path, external])
        self.assertFalse(warnings)
        self.assertEqual(len(keys), 1)
        slide = self.project.slides[keys[0]]
        self.assertNotEqual(slide["id"], self.job["reference"]["id"])
        # A saved job from an individually selected file may later be opened from its parent tree.
        saved = dict(slide, path="fixed.ome.tif", id="fixed.ome.tif#0")
        box = [10, 18, 301, 101]
        region = dict(
            self.job,
            schema=REGION_JOB,
            name="Tissue",
            reference=saved,
            referenceBox=box,
            mergeChannels=True,
            targets=[dict(t, box=box) for t in self.job["targets"]],
        )
        single = dict(region, name="Second tissue", mergeChannels=False)
        dest = self.project.execute(
            {"schema": BATCH, "jobs": [region, single]}, self.output
        )
        results = json.loads((dest / "results.json").read_text())
        (merged,) = [r for r in results if r["role"] == "merged"]
        self.assertFalse((dest / "region-02" / "merged.ome.tiff").exists())
        with tifffile.TiffFile(dest / merged["file"]) as t:
            self.assertTrue(t.is_bigtiff and t.is_ome and t.pages[0].is_tiled)
            self.assertEqual(t.series[0].axes, "CYX")
            self.assertEqual(t.series[0].dtype, np.uint16)
            self.assertEqual(t.series[0].shape, (7, 101, 301))
            pixels = ElementTree.fromstring(t.ome_metadata).find(".//{*}Pixels")
            self.assertEqual(
                [float(pixels.get("PhysicalSize" + axis)) for axis in "XY"],
                [0.41, 0.42],
            )
            names = [c.get("Name") for c in pixels.findall("{*}Channel")]
            self.assertEqual(
                [c.get("Color") for c in pixels.findall("{*}Channel")],
                ["-16776961", "16711935", "65535", None, None, None, None],
            )
            self.assertEqual(names, [ch["name"] for ch in merged["channels"]])
            self.assertEqual(len(set(names)), 7)
            self.assertEqual(
                [ch["sourceName"] for ch in merged["channels"]],
                ["Red", "Green", "Blue", "DAPI", "CD3", "DAPI", "CD3"],
            )
            for level, pyramid in enumerate(t.series[0].levels):
                planes = []
                for component in results[:3]:
                    with tifffile.TiffFile(dest / component["file"]) as f:
                        a = f.series[0].levels[level].asarray()
                        planes.extend(
                            np.moveaxis(a, 2, 0) if f.series[0].axes == "YXS" else a
                        )
                np.testing.assert_array_equal(pyramid.asarray(), np.stack(planes))
        with (
            patch("project.write_merged", side_effect=OSError("disk full")),
            self.assertRaises(OSError),
        ):
            self.project.execute(region, self.output)
        self.assertEqual(list(self.output.iterdir()), [dest])

    def test_fluorescence_filter_order_and_display(self):
        prefix = "mirax.HIERARCHICAL."
        props = {
            prefix + "HIER_COUNT": "1",
            prefix + "HIER_0_NAME": "Slide filter level",
            prefix + "HIER_0_COUNT": "2",
        }
        for i, name in enumerate(["Rhodamine", "FITC"]):
            props[prefix + f"HIER_0_VAL_{i}_SECTION"] = name
            for key, value in {
                "STORING_CHANNEL_NUMBER": str(i),
                "DATA_IN_THIS_FILTER_LEVEL": "group0",
                "FILTER_NAME": name,
            }.items():
                props["mirax." + name + "." + key] = value
        self.assertEqual(mirax_filters(props)[:2], (["Rhodamine", "FITC"], [2, 1]))
        for change in (
            {"mirax.FITC.DATA_IN_THIS_FILTER_LEVEL": "group1"},
            {"mirax.GENERAL.VIMSLIDE_SLIDE_BITDEPTH": "16"},
        ):
            with self.assertRaises(ValueError):
                mirax_filters(dict(props, **change))
        desc = {"rgb": False, "channels": ["Rhodamine", "FITC"]}

        def plane(c):
            return Image.fromarray(np.full((4, 5), [160, 200][c], np.uint8))

        overlay = render_display(desc, "mix:1:00ff00,0:ffff00", plane)
        self.assertEqual(overlay.getpixel((2, 1)), (160, 255, 0))
        with self.assertRaises(ValueError):
            render_display(desc, "mix:1:00ff00,1:ffffff", plane)

    def test_native_histograms_windows_and_lossless_portable_planes(self):
        slide = self.project.manifest(portable=True)["slides"][0]
        self.assertEqual(slide["displayInfo"], self.project.display_info(slide["id"]))
        for i, (p, h) in enumerate(
            zip(slide["planes"], slide["displayInfo"]["channels"])
        ):
            samples = np.frombuffer(
                zlib.decompress(base64.b64decode(p["data"])), dtype="<u2"
            ).reshape(p["height"], p["width"])
            np.testing.assert_array_equal(samples, self.pixels[i])
            self.assertEqual(sum(h["bins"]), h["count"])
            self.assertEqual(h["domain"], [0, 65535])
            self.assertGreater(h["auto"][1], 255)
        src = np.array([[500, 1000, 1500, 2000, 3000]], dtype=np.uint16)
        img = render_layers(slide, 'v1:[[1,"ff00ff",1000,2000]]', lambda c: src)
        np.testing.assert_array_equal(
            np.asarray(img)[0],
            [(0, 0, 0), (0, 0, 0), (128, 0, 128), (255, 0, 255), (255, 0, 255)],
        )
        rgb = np.array([[[25, 90, 255]]], np.uint8)
        settings = 'v1:[[0,"ff0000",25,225],[1,"00ff00",25,225],[2,"0000ff",25,225]]'
        self.assertEqual(
            render_layers(
                {"rgb": True, "channels": ["R", "G", "B"]}, settings, lambda c: rgb
            ).getpixel((0, 0)),
            (0, 83, 255),
        )
        self.assertEqual(
            render_layers(slide, "v1:[]", lambda c: src).getpixel((0, 0)), (0, 0, 0)
        )
        for spec in (
            'v1:[[0,"ffffff",1,1]]',
            'v1:[[0,"ffffff",0,NaN]]',
            'v1:[[8,"ff0000",0,10]]',
        ):
            with self.assertRaises(ValueError):
                render_layers(slide, spec, lambda c: src)
        h = histogram(np.array([-0.25, 0.5, float("nan")]), np.dtype("float32"))
        self.assertEqual(h["count"], 2)
        self.assertLess(h["auto"][0], 0)

        preview = aligned_overview(
            self.project,
            {
                "job": dict(self.job, targets=[self.job["targets"][1]]),
                "referenceChannel": 'v1:[[0,"ff0000",0,2000]]',
                "channel": 'v1:[[1,"00ff00",901,4000]]',
            },
        )
        for key, expected in [
            ("referenceUrl", [round(int(self.pixels[0, 100, 150]) * 255 / 2000), 0, 0]),
            ("url", [0, round((int(self.pixels[1, 100, 150]) - 901) * 255 / 3099), 0]),
        ]:
            with Image.open(
                io.BytesIO(base64.b64decode(preview[key].split(",")[1]))
            ) as img:
                np.testing.assert_allclose(img.getpixel((150, 100)), expected, atol=3)

    def test_valis_refinement_composes_in_reference_overview_coordinates(self):
        box = [6, 12, 231, 145]
        fixed = [[20, 20], [190, 20], [20, 110], [190, 110], [75, 80], [120, 50]]
        paired = [
            [x + 11 + (6 if i == 4 else 0), y + 2] for i, (x, y) in enumerate(fixed)
        ]
        ref_box, mov_box = box, [25, 30, 270, 161]

        def observations(points, origin):
            return [
                {"id": i + 1, "point": [x + origin[0], y + origin[1]]}
                for i, (x, y) in enumerate(points)
            ]

        t = dict(
            self.job["targets"][0],
            box=mov_box,
            method="valis-refine",
            transform="bspline",
            points=observations(paired, mov_box),
            movingChannel=1,
        )
        job = dict(
            self.job,
            schema=REGION_JOB,
            referenceBox=ref_box,
            name="Section",
            landmarks=observations(fixed, ref_box),
            targets=[t],
        )
        matrix = [[0.99, -0.05, 2.4], [0.05, 0.99, -0.7]]
        with (
            patch("automatic.worker_python", return_value=Path(sys.executable)),
            patch("automatic.OVERVIEW_LIMIT", 101),
            patch(
                "automatic.call_worker",
                return_value={
                    "overviewMatrix": matrix,
                    "inliers": 12,
                    "featureRmsOverviewPixels": 0.5,
                },
            ) as worker,
        ):
            self.project.plan_exports(job, preflight=True)
            worker.assert_not_called()
            _, plans = self.project.validate(job)
            mapping, stats = plans[0][2:]
            ref_img, mov_img, mask = worker.call_args.args
            self.assertEqual(ref_img.shape, (63, 101))
            self.assertEqual(mov_img.shape, ref_img.shape)
            self.assertEqual(mask.shape, ref_img.shape)
            self.assertEqual(stats["matchingChannels"], [0, 1])
            points = np.array([[20.25, 35.5], [90.5, 78], [160, 65]])
            scale = np.array([101 / 231, 63 / 145])
            transformed = ((points + 0.5) * scale - 0.5) @ np.array(matrix)[
                :, :2
            ].T + np.array(matrix)[:, 2]
            manual = dict(job, targets=[dict(t, method="landmarks")])
            _, manual_plans = self.project.validate(manual)
            expected = manual_plans[0][2]((transformed + 0.5) / scale - 0.5)
            np.testing.assert_allclose(mapping(points), expected)
            self.project.plan_exports(job)
            worker.assert_called_once()
            with self.assertRaisesRegex(ValueError, "registration channel"):
                self.project.validate(dict(job, targets=[dict(t, movingChannel=4)]))
        with (
            patch(
                "automatic.worker_python", return_value=self.output / "missing-python"
            ),
            self.assertRaisesRegex(ValueError, "optional VALIS"),
        ):
            self.project.plan_exports(job, preflight=True)

    @unittest.skipUnless(
        os.environ.get(
            "IMAGE_ALIGN_TOOLKIT_TEST_VALIS",
            os.environ.get("PYRAMID_REGISTER_TEST_VALIS"),
        )
        == "1",
        "optional VALIS integration",
    )
    def test_real_valis_automatic_and_landmark_refined_pyramids(self):
        root = Path(self.tmp.name)
        signal = np.random.default_rng(82).integers(
            100, 60000, (260, 380), dtype=np.uint16
        )
        other = np.full_like(signal, 937)
        reference = np.stack([signal, other])
        moving = np.stack([other, np.roll(signal, (9, 17), (0, 1))])
        paths = []
        for name, pixels in (("ref", reference), ("mov", moving)):
            path = root / (name + ".ome.tif")
            tifffile.imwrite(
                path,
                pixels,
                metadata={"axes": "CYX"},
                photometric="minisblack",
                tile=(64, 64),
            )
            paths.append(path)
        ids, _ = self.project.add_inputs(paths)
        ref, mov = (self.project.slides[i] for i in ids)
        target = dict(
            self.job["targets"][0],
            slide=mov,
            box=[25, 20, 300, 215],
            referenceChannel=0,
            movingChannel=1,
            method="valis-auto",
            points=[],
        )
        region = dict(
            self.job,
            name="Core",
            schema=REGION_JOB,
            landmarks=[],
            reference=ref,
            referenceBox=[20, 15, 280, 204],
            targets=[target],
            mergeChannels=True,
        )
        for method in ("valis-auto", "valis-refine"):
            if method == "valis-refine":
                region["landmarks"] = [{"id": 1, "point": [86, 70]}]
                target.update(method=method, points=[{"id": 1, "point": [99, 82]}])
            preview = aligned_overview(
                self.project, {"job": region, "channel": 1, "referenceChannel": 0}
            )
            self.assertGreater(preview["inliers"], 12)
            dest = self.project.execute(region, self.output)
            result = json.loads((dest / "results.json").read_text())[1]
            self.assertEqual(result["overviewMatrix"], preview["overviewMatrix"])
            self.assertEqual(result["matchingChannels"], [0, 1])
            self.assertEqual(result["method"], method)
            if method == "valis-refine":
                self.assertAlmostEqual(result["initialLandmarkRmsMovingPixels"], 0)
                self.assertAlmostEqual(result["rmsMovingPixels"], 5, delta=0.3)
            aligned = tifffile.imread(dest / result["file"])
            np.testing.assert_array_equal(aligned[0, 10:-10, 10:-10], 937)
            np.testing.assert_array_equal(
                aligned[1, 10:-10, 10:-10], signal[25:209, 30:290]
            )
            np.testing.assert_array_equal(
                tifffile.imread(dest / "merged.ome.tiff")[2:], aligned
            )
        published = set(self.output.iterdir())
        target.update(method="valis-auto", movingChannel=0)
        with self.assertRaisesRegex(ValueError, "Too few features"):
            self.project.execute(region, self.output)
        self.assertEqual(set(self.output.iterdir()), published)

    def test_experiment_queue_checkpoints_and_continues_after_failure(self):
        box = [5, 10, 50, 45]
        first = dict(
            self.job,
            schema=REGION_JOB,
            id="a",
            name="Section A",
            referenceBox=box,
            subfolder="H&E section",
            mergeChannels=True,
            targets=[dict(t, box=box, method="landmarks") for t in self.job["targets"]],
        )
        second = dict(first, id="b", name="Section B", subfolder="failure")
        third = dict(first, id="c", subfolder="", name="Section C", mergeChannels=False)
        held = dict(first, id="d", enabled=False, referenceBox=None, targets=[])
        doc = {
            "schema": EXPERIMENT,
            "name": "Imaging experiment",
            "jobs": [first, held, second, third],
        }
        run = ExperimentRun(self.project, doc, self.output)
        run.prepare()
        self.assertEqual(json.loads((run.folder / "experiment.json").read_text()), doc)
        original = self.project.execute

        def write(job, *args, **kwargs):
            if job["id"] == "b":
                raise OSError("scanner read failure")
            return original(job, *args, **kwargs)

        with patch.object(self.project, "execute", side_effect=write):
            result = run.execute()
        self.assertEqual(result, json.loads((run.folder / "run.json").read_text()))
        self.assertEqual(result["status"], "partial")
        self.assertEqual(
            [r["status"] for r in result["jobs"]],
            ["complete", "held", "failed", "complete"],
        )
        self.assertTrue((run.folder / "H&E section" / "merged.ome.tiff").is_file())
        self.assertTrue((run.folder / "region-04" / "reference.ome.tif").is_file())
        self.assertFalse((run.folder / "failure").exists())
        self.assertIn("scanner read failure", result["jobs"][2]["error"])
        for invalid in (
            dict(second, subfolder="../escapes"),
            dict(second, subfolder="h&e section"),
            dict(second, id="a"),
            dict(second, targets=[dict(first["targets"][0], method="unknown")]),
        ):
            with self.assertRaises(ValueError):
                ExperimentRun(
                    self.project, dict(doc, jobs=[first, invalid]), self.output
                )
        self.assertEqual(list(self.output.iterdir()), [run.folder])

    def test_region_batch_reuses_slides_and_clips_moving_field(self):
        first = dict(
            self.job,
            schema=REGION_JOB,
            name="Upper section",
            referenceBox=[10, 18, 301, 101],
            targets=[
                dict(self.job["targets"][0], box=[14, 21, 290, 80]),
                dict(self.job["targets"][1], box=[10, 18, 301, 101]),
            ],
        )
        second = dict(
            first,
            name="Lower section",
            referenceBox=[32, 150, 81, 91],
            landmarks=[{"id": 1, "point": [35, 157]}],
            targets=[
                dict(
                    first["targets"][0],
                    box=[62, 130, 81, 91],
                    points=[{"id": 1, "point": [65, 137]}],
                )
            ],
        )
        batch = {"schema": BATCH, "jobs": [first, second]}
        dest = self.project.execute(batch, self.output)
        results = json.loads((dest / "results.json").read_text())
        self.assertEqual(
            [r["role"] for r in results],
            ["reference", "moving", "moving", "reference", "moving"],
        )
        expected = np.zeros((2, 101, 301), np.uint16)
        expected[:, 1:81, 1:291] = self.pixels[:, 21:101, 14:304]
        for r, pixels in zip(
            results,
            [
                self.pixels[:, 18:119, 10:311],
                expected,
                self.pixels[:, 18:119, 10:311],
                self.pixels[:, 150:241, 32:113],
                self.pixels[:, 130:221, 62:143],
            ],
        ):
            with tifffile.TiffFile(dest / r["file"]) as tif:
                np.testing.assert_array_equal(tif.asarray(), pixels)
                self.assertEqual(tif.series[0].axes, "CYX")
                if pixels.shape[2] > 256:
                    self.assertEqual(tif.series[0].levels[1].shape, (2, 51, 151))
        self.assertNotEqual(results[1]["file"], results[-1]["file"])
        p = aligned_overview(
            self.project,
            {
                "job": dict(first, targets=first["targets"][:1]),
                "channel": 0,
                "referenceChannel": 1,
            },
        )
        for key in ("url", "referenceUrl"):
            with Image.open(
                io.BytesIO(base64.b64decode(p[key].split(",")[1]))
            ) as image:
                self.assertEqual(image.size, (301, 101))
                if key == "url":
                    self.assertEqual(np.asarray(image)[-1].max(), 0)

    def test_region_validation_precedes_export_and_uses_crop_local_spline(self):
        ref_box, moving_box = [2, 7, 101, 101], [242, 153, 101, 101]
        pts = [[1, 1], [91, 1], [5, 94], [96, 89], [48, 51], [40, 70], [27, 38]]
        moving_pts = np.array(pts)
        moving_pts[4] += [7, -8]
        fixed = [{"id": i + 1, "point": [x + 2, y + 7]} for i, (x, y) in enumerate(pts)]
        moved = [
            {"id": i + 1, "point": [int(x) + 242, int(y) + 153]}
            for i, (x, y) in enumerate(moving_pts)
        ]
        r = dict(
            self.job,
            schema=REGION_JOB,
            referenceBox=ref_box,
            landmarks=fixed,
            targets=[
                dict(
                    self.job["targets"][0],
                    transform="bspline",
                    box=moving_box,
                    points=moved,
                )
            ],
        )
        desc, plans = self.project.validate(r)
        expected = fit(
            "bspline",
            [{"reference": a, "moving": b} for a, b in zip(pts, moving_pts)],
            desc,
            desc,
        )
        query = np.array([[30, 40], [61, 53]])
        np.testing.assert_allclose(plans[0][2](query), expected(query))
        for invalid in (
            None,
            [0, 0, 0, 10],
            [0.5, 1, 22, 22],
            [-1, 0, 5, 5],
            [200, 180, 300, 300],
            [0, 0, 20, 20],
        ):
            with self.subTest(box=invalid), self.assertRaises(ValueError):
                self.project.execute(
                    {"schema": BATCH, "jobs": [r, dict(r, referenceBox=invalid)]},
                    self.output,
                )
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
