"""ImageAlignToolkit workstation service and headless compute entry point."""

if __name__ == "__main__":
    # Hold the running revision before importing its readers and worker modules.
    from workstation_update import hold_session

    hold_session()

import argparse
import base64
import io
import json
import math
import re
import secrets
import sys
import threading
from collections import Counter
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates

import usage
from automatic import matching_warning_pixels, worker_python
from cycles import import_cycles
from display import render_layers
from experiment import EXPERIMENT, ExperimentRun
from pick_inputs import browse_folders, facility_drives, open_output_folder
from pick_inputs import choose as choose_paths
from project import BATCH, Project, crop_descriptor, discover_inputs
from readers import (
    CroppedSlide,
    contrast_window,
    display_image,
    existing_input_path,
    fit_size,
    image_url,
)


def start_run_usage(document, experiment):
    if experiment is not None:
        sections = (job for _, job, _ in experiment.jobs)
    else:
        sections = document["jobs"] if document.get("schema") == BATCH else [document]
    methods = Counter(
        t.get("method", "landmarks") for job in sections for t in job["targets"]
    )
    return usage.RunUsage(document["operator"], methods)


def query_channel(desc, value):
    if desc["rgb"]:
        return None
    channel = int(value)
    if not 0 <= channel < len(desc["channels"]):
        raise ValueError("Unknown display channel")
    return channel


def render_display(desc, value, read_plane):
    """Display one channel or add false-coloured, independently windowed planes."""
    if not isinstance(value, str) or not value.startswith("mix:"):
        return read_plane(query_channel(desc, value))
    if desc["rgb"]:
        raise ValueError("RGB slides use their original colours")
    layers = value[4:].split(",")
    if len(layers) > len(desc["channels"]):
        raise ValueError("Too many display channels")
    result = None
    seen = set()
    for layer in layers:
        match = re.fullmatch(r"(\d+):([0-9a-fA-F]{6})", layer)
        if not match:
            raise ValueError("Select at least one channel and a valid display colour")
        c = query_channel(desc, match[1])
        if c in seen:
            raise ValueError("Duplicated display channel")
        seen.add(c)
        plane = np.asarray(read_plane(c), dtype=np.uint16)
        color = np.frombuffer(bytes.fromhex(match[2]), dtype=np.uint8)
        tinted = (plane[..., None] * color + 127) // 255
        result = tinted if result is None else np.minimum(result + tinted, 255)
    return Image.fromarray(result.astype(np.uint8))


def aligned_overview(project, payload):
    job = payload["job"]
    if len(job["targets"]) != 1 and job.get("sequenceMode") != "previous":
        raise ValueError("Preview one moving slide at a time")
    pair_fits = []

    def collect_fit(slide_id, stats):
        fields = (
            "method",
            "model",
            "featureInliers",
            "inliers",
            "featureRmsOverviewPixels",
            "rmsMovingPixels",
            "needsReview",
            "reviewReason",
        )
        pair_fits.append(
            dict(slideId=slide_id, **{k: stats[k] for k in fields if k in stats})
        )

    reference, plans = project.validate(
        job, preview_stage=payload.get("stage", "final"), on_pair_fit=collect_fit
    )
    target, moving, mapping, stats = plans[-1]

    def region_overview(slide, selected, level):
        with project.locks[slide["id"]]:
            crop = CroppedSlide(project.reader(slide["id"]), slide["box"], level)
            if isinstance(selected, str) and selected.startswith("v1:"):
                return render_layers(slide, selected, crop.overview)

            def read(c):
                raw = crop.overview(c)
                return display_image(raw, contrast_window(raw))

            return render_display(slide, selected, read)

    w, h = fit_size(reference["width"], reference["height"], 1000)
    underlay = image_url(
        region_overview(
            reference,
            payload.get("referenceChannel", 0),
            plans[0][0].get("referenceLevel"),
        ).resize((w, h), Image.Resampling.BILINEAR)
    )
    raw = np.asarray(
        region_overview(moving, payload["channel"], target.get("movingLevel"))
    )
    yy, xx = np.mgrid[:h, :w]
    grid = np.column_stack(
        [
            (xx.ravel() + 0.5) * reference["width"] / w - 0.5,
            (yy.ravel() + 0.5) * reference["height"] / h - 0.5,
        ]
    )
    # Chunking limits temporary TPS kernel matrices on large point sets.
    transformed = np.concatenate(
        [mapping(part) for part in np.array_split(grid, math.ceil(len(grid) / 8192))]
    )
    coords = (
        (transformed + 0.5)
        * [raw.shape[1] / moving["width"], raw.shape[0] / moving["height"]]
        - 0.5
    ).T[::-1]
    order = 0 if target["interpolation"] == "nearest" else 1
    if raw.ndim == 3:
        result = np.stack(
            [
                map_coordinates(raw[..., c], coords, order=order, mode="nearest")
                for c in range(3)
            ],
            axis=-1,
        )
    else:
        result = map_coordinates(raw, coords, order=order, mode="nearest")
    valid = np.round(transformed, 8)
    result[
        np.any(
            (valid < 0) | (valid > [moving["width"] - 1, moving["height"] - 1]), axis=1
        )
    ] = 0
    image = Image.fromarray(result.reshape(h, w, *raw.shape[2:]))
    data = io.BytesIO()
    image.save(data, "PNG")
    return dict(
        referenceUrl=underlay,
        pairFits=pair_fits,
        url="data:image/png;base64," + base64.b64encode(data.getvalue()).decode(),
        **stats,
    )


def serve(project, output, port, launch=False, *, state=None, submitted=None):
    """Serve a workstation, optionally carrying its session across a local relocation."""
    token = secrets.token_urlsafe()
    lock = threading.Lock()
    state = {"status": "idle"} if state is None else state.copy()
    picker_lock = threading.Lock()
    operators = {}

    class Handler(SimpleHTTPRequestHandler):
        def reply(self, data, mime="application/json", code=200, cache="no-store"):
            if mime == "application/json":
                data = json.dumps(data, allow_nan=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache)
            self.end_headers()
            self.wfile.write(data)

        def local(self):
            return self.headers.get("Host") in {
                f"127.0.0.1:{self.server.server_port}",
                f"localhost:{self.server.server_port}",
            }

        def do_GET(self):
            if not self.local():
                return self.send_error(403)
            url = urlsplit(self.path)
            if not url.path.startswith("/api/"):
                return super().do_GET()
            try:
                if url.path == "/api/workspace":
                    manifest = project.manifest()
                    return self.reply(
                        dict(
                            **manifest,
                            locations={
                                s["id"]: str(project.paths[s["id"]])
                                for s in manifest["slides"]
                            },
                            regionJobs=True,
                            slideImport=True,
                            importReview=True,
                            scopedImport=True,
                            folderBrowser=True,
                            openOutputFolder=True,
                            desktopFolderPicker=(
                                "windows" if sys.platform == "win32" else "desktop"
                            ),
                            folderPickerWindowTitle=folder_picker_title,
                            facilityStorage=sys.platform == "win32",
                            operatorSessions=True,
                            linkedImages=True,
                            displayControls=True,
                            experimentQueue=True,
                            resolutionSelection=True,
                            matchingWarningPixels=matching_warning_pixels(),
                            cyclicRegistration=True,
                            roundLandmarks=True,
                            stagedPreviews=True,
                            curationLabels=True,
                            valisWorker=worker_python().is_file(),
                            token=token,
                            output=str(output.resolve()),
                        )
                    )
                if url.path == "/api/status":
                    with lock:
                        info = state.copy()
                    return self.reply(info)
                if url.path == "/api/submitted-experiment":
                    with lock:
                        document = submitted
                    if document is None:
                        raise ValueError(
                            "There is no submitted experiment in this session"
                        )
                    return self.reply(document)
                query = {k: v[0] for k, v in parse_qs(url.query).items()}
                key = query["id"]
                desc = project.slides[key]
                if url.path == "/api/thumbnail":
                    box = (
                        [int(v) for v in query["box"].split(",")]
                        if "box" in query
                        else [0, 0, desc["width"], desc["height"]]
                    )
                    crop_descriptor(desc, box)
                    with project.locks[key]:
                        slide = CroppedSlide(project.reader(key), box)
                        raw = slide.overview(
                            query_channel(desc, query.get("c", 0)), 192
                        )
                        thumb = display_image(raw, contrast_window(raw))
                    buf = io.BytesIO()
                    thumb.save(buf, "JPEG", quality=85)
                    return self.reply(
                        buf.getvalue(), "image/jpeg", cache="private, max-age=3600"
                    )
                if url.path == "/api/display":
                    return self.reply(project.display_info(key))
                if url.path == "/api/overview":
                    return self.reply(
                        project.overview(key, query_channel(desc, query.get("c", 0)))
                    )
                if url.path != "/api/tile":
                    return self.send_error(404)
                level, tx, ty = (int(query[k]) for k in ("level", "x", "y"))
                top = math.ceil(math.log2(max(desc["width"], desc["height"])))
                if not 0 <= level <= top or min(tx, ty) < 0:
                    raise ValueError("Invalid tile")
                ds = 2 ** (top - level)
                x, y = tx * 256 * ds, ty * 256 * ds
                w, h = (
                    min(256 * ds, desc["width"] - x),
                    min(256 * ds, desc["height"] - y),
                )
                if min(w, h) <= 0:
                    raise ValueError("Tile outside slide")
                with project.locks[key]:

                    def raw(c):
                        return project.reader(key).read_detail(
                            (x, y, w, h),
                            (math.ceil(w / ds), math.ceil(h / ds)),
                            c,
                            int(query["detail"]) if "detail" in query else None,
                        )

                    spec = query.get("c", "0")
                    if spec.startswith("v1:"):
                        tile = render_layers(desc, spec, raw)
                    else:
                        tile = render_display(
                            desc,
                            spec,
                            lambda c: display_image(
                                raw(c), project.overview(key, c)["window"]
                            ),
                        )
                buf = io.BytesIO()
                tile.save(buf, "JPEG", quality=90)
                return self.reply(buf.getvalue(), "image/jpeg")
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
            except Exception as err:  # noqa: BLE001 - report reader and worker errors to the UI
                return self.reply({"error": str(err)}, code=400)

        def do_POST(self):
            nonlocal submitted
            if not self.local() or self.headers.get("X-Register-Session") != token:
                return self.send_error(403)
            try:
                length = int(self.headers.get("Content-Length", 0))
                if not 0 < length <= 8 * 1024**2:
                    raise ValueError("Job must be smaller than 8 MiB")
                data = json.loads(self.rfile.read(length))
                if self.path == "/api/operator":
                    name = usage.operator_name(data.get("name", ""))
                    session = usage.record("session", name)
                    usage.store(session)
                    with lock:
                        operators[session["id"]] = name
                    return self.reply({"id": session["id"], "name": name})
                if self.path == "/api/browse-folders":
                    return self.reply(browse_folders(data, project.root))
                if self.path == "/api/open-output-folder":
                    directory = data.get("directory", "")
                    if not isinstance(directory, str):
                        raise ValueError("Enter a workstation folder path.")
                    open_output_folder(
                        Path(directory).expanduser() if directory else output.resolve()
                    )
                    return self.reply({"opened": True})
                if self.path == "/api/storage-drives":
                    return self.reply({"drives": facility_drives()})
                if self.path == "/api/cycles":
                    root = Path(data["directory"]).expanduser()
                    if not root.is_absolute():
                        raise ValueError("Enter an absolute workstation folder path")
                    sections = import_cycles(
                        project, root, data["channel"], data.get("order", [])
                    )
                    ids = [key for section in sections for key in section["rounds"]]
                    return self.reply(
                        {
                            "sections": sections,
                            "slides": [project.slides[k] for k in ids],
                            "locations": {k: str(project.paths[k]) for k in ids},
                        }
                    )
                if self.path in (
                    "/api/pick-folder", "/api/output-folder", "/api/cycle-folder"
                ):
                    purpose = {
                        "/api/output-folder": "output", "/api/cycle-folder": "folder"
                    }.get(self.path, data.get("purpose"))
                    if purpose not in ("scanner", "tree", "output", "folder"):
                        raise ValueError("Unknown folder selection")
                    if not picker_lock.acquire(blocking=False):
                        raise ValueError("A workstation file picker is already open")
                    try:
                        start = Path(
                            data.get("directory")
                            or (output if purpose == "output" else project.root)
                        ).expanduser()
                        if not start.is_absolute() or not start.is_dir():
                            start = project.root
                        paths = choose_paths(
                            purpose,
                            start,
                            browser_title=(
                                folder_picker_title if self.path == "/api/pick-folder" else ""
                            ),
                        )
                        return self.reply({"directory": paths[0] if paths else None})
                    finally:
                        picker_lock.release()
                if self.path in ("/api/add-slides", "/api/discover-slides"):
                    mode = data.get("mode")
                    scope = data.get("scope")
                    if scope not in (None, "scanner", "tree"):
                        raise ValueError("Unknown image discovery scope")
                    if mode in ("files", "folder"):
                        if not picker_lock.acquire(blocking=False):
                            return self.reply(
                                {"error": "A workstation picker is already open."},
                                code=409,
                            )
                        try:
                            paths = choose_paths(
                                scope if mode == "folder" and scope else mode,
                                project.root,
                            )
                        finally:
                            picker_lock.release()
                        if not paths:
                            return self.reply(
                                {
                                    "cancelled": True,
                                    "files": [],
                                    "slides": [],
                                    "locations": {},
                                    "warnings": [],
                                }
                            )
                    elif mode == "paths":
                        paths = data.get("paths")
                        if not isinstance(paths, list) or not all(
                            isinstance(p, str)
                            and p
                            and Path(p).expanduser().is_absolute()
                            for p in paths
                        ):
                            raise ValueError(
                                "Enter absolute file or folder paths on the workstation"
                            )
                    else:
                        raise ValueError("Choose files or a slide folder")
                    if self.path == "/api/discover-slides":
                        candidates, warnings = discover_inputs(paths, scope=scope)
                        with project.catalog_lock:
                            files = [
                                {"path": str(path), "imported": path in project.by_file}
                                for path in candidates
                            ]
                        return self.reply({"files": files, "warnings": warnings})
                    ids, warnings = project.add_inputs(paths, scope=scope)
                    for group in data.get("rounds", []):
                        ids.append(project.resolve_source(group)["id"])
                    if paths and not ids and not warnings:
                        warnings.append(
                            "No slides found. Select the marker files or their parent folder."
                        )
                    return self.reply(
                        {
                            "slides": [project.slides[k] for k in ids],
                            "locations": {k: str(project.paths[k]) for k in ids},
                            "warnings": warnings,
                        }
                    )
                if self.path == "/api/preview":
                    operator = operators.get(self.headers.get("X-Usage-Session"), "")
                    preview = usage.record("preview", operator)
                    try:
                        view = aligned_overview(project, data)
                    except Exception:
                        usage.store(dict(preview, status="failed"))
                        raise
                    usage.store(dict(preview, status="complete"))
                    return self.reply(view)
                if self.path != "/api/run":
                    return self.send_error(404)
                operator = operators.get(self.headers.get("X-Usage-Session"), "")
                data = usage.attributed_job(data, operator)
                experiment = None
                if data.get("schema") == EXPERIMENT:
                    destination = data.get("output", {}).get("directory", "")
                    if not isinstance(destination, str) or (
                        destination and not Path(destination).expanduser().is_absolute()
                    ):
                        raise ValueError(
                            "Use an absolute workstation path for the output folder"
                        )
                    experiment = ExperimentRun(
                        project,
                        data,
                        Path(destination).expanduser() if destination else output,
                    )
                else:
                    project.plan_exports(data, preflight=True)
                with lock:
                    if state["status"] == "running":
                        return self.reply(
                            {"error": "The workstation is already processing a job"},
                            code=409,
                        )
                    if experiment:
                        experiment.prepare()
                        submitted = data
                        state.clear()
                        state.update(
                            experiment.state,
                            jobs=[dict(row) for row in experiment.state["jobs"]],
                        )
                    else:
                        submitted = None
                        state.clear()
                        state.update(
                            status="running", progress=0, label="Starting export"
                        )
                    activity = start_run_usage(data, experiment)

                def publish(snapshot):
                    activity.checkpoint(snapshot)
                    with lock:
                        state.update(snapshot)

                def progress(label, fraction):
                    with lock:
                        state.update(progress=fraction, label=label)

                def run():
                    try:
                        if experiment:
                            experiment.execute(publish)
                            return
                        folder = project.execute(data, output, progress)
                        result = {
                            "status": "complete",
                            "folder": str(folder),
                            "progress": 1,
                        }
                    except Exception as err:  # noqa: BLE001 - report reader and worker errors to the UI
                        result = {"status": "failed", "error": str(err)}
                    activity.checkpoint(result)
                    with lock:
                        state.update(result)

                threading.Thread(target=run).start()
                return self.reply({"status": "running"}, code=202)
            except Exception as err:  # noqa: BLE001 - report reader and worker errors to the UI
                return self.reply({"error": str(err)}, code=400)

        def log_request(self, code="-", size="-"):
            if isinstance(code, int) and code >= 400:
                super().log_request(code, size)

    handler = partial(Handler, directory=str(Path(__file__).parent / "web"))
    with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        folder_picker_title = f"ImageAlignToolkit - Choose folder ({server.server_port})"
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Open {url}  |  {len(project.slides)} slide(s)", flush=True)
        if launch:
            import webbrowser

            webbrowser.open(url)
        server.serve_forever()


def main():
    parser = argparse.ArgumentParser(
        description="ImageAlignToolkit bioimage registration workstation"
    )
    commands = parser.add_subparsers(dest="command", required=True)
    web = commands.add_parser("serve", help="Open a workstation registration session")
    web.add_argument("--port", type=int, default=8765)
    commands.add_parser("workstation", help="Open Setup with an empty image library")
    portable = commands.add_parser(
        "prepare", help="Build a portable browser overview workspace"
    )
    portable.add_argument("workspace", type=Path)
    worker = commands.add_parser("run", help="Run a saved registration job")
    worker.add_argument("job", type=Path)
    worker.add_argument(
        "--operator",
        default="",
        help="Name or initials for this run and the facility usage report",
    )
    for cmd in (web, portable, worker):
        cmd.add_argument(
            "--slides",
            required=cmd is not web,
            default=[],
            nargs="+",
            type=Path,
            help="One or more scanner files or dataset folders",
        )
    for cmd in (web, worker):
        cmd.add_argument(
            "--output",
            required=True,
            type=Path,
            help="Destination for registered pyramids",
        )
    args = parser.parse_args()
    if args.command == "workstation":
        args.slides = []
        args.output = Path.home() / "ImageAlignToolkit-results"
    first = (
        existing_input_path(args.slides[0]) if args.slides else Path.home()
    )
    project = Project(first if first.is_dir() else first.parent, args.slides)
    try:
        for warning in project.warnings:
            print(warning, file=sys.stderr)
        if args.command == "workstation":
            serve(project, args.output, 0, launch=True)
        elif args.command == "serve":
            serve(project, args.output, args.port)
        elif args.command == "prepare":
            manifest = project.manifest(portable=True)
            with args.workspace.open("x", encoding="utf-8") as stream:
                json.dump(manifest, stream, allow_nan=False)
            print(args.workspace.resolve())
        else:
            operator = usage.operator_name(args.operator)
            job = usage.attributed_job(
                json.loads(args.job.read_text(encoding="utf-8")), operator
            )
            last = -1

            def report(label, fraction):
                nonlocal last
                percent = int(100 * fraction)
                if percent != last:
                    print(f"{percent:3}%  {label}", flush=True)
                    last = percent

            if job.get("schema") == EXPERIMENT:
                experiment = ExperimentRun(project, job, args.output)
                experiment.prepare()
                activity = start_run_usage(job, experiment)

                def checkpoint(snapshot):
                    activity.checkpoint(snapshot)
                    report(snapshot["label"], snapshot["progress"])

                try:
                    result = experiment.execute(checkpoint)
                except Exception:
                    activity.checkpoint({"status": "failed"})
                    raise
                print(experiment.folder)
                if result["status"] != "complete":
                    raise ValueError(
                        f"Some sections failed. See {experiment.folder / 'run.json'}"
                    )
            else:
                project.plan_exports(job, preflight=True)
                activity = start_run_usage(job, None)
                try:
                    folder = project.execute(job, args.output, report)
                except Exception:
                    activity.checkpoint({"status": "failed"})
                    raise
                activity.checkpoint({"status": "complete"})
                print(folder)
    finally:
        project.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception as error:  # noqa: BLE001 - CLI error boundary
        sys.exit(f"ImageAlignToolkit: {error}")
