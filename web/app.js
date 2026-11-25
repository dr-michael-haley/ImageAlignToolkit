/* global OpenSeadragon */
"use strict";

const $ = (id) => document.getElementById(id);
const minima = {
  translation: 1,
  rigid: 2,
  similarity: 2,
  affine: 3,
  tps: 3,
  bspline: 6,
};
const app = {
  slides: new Map(),
  token: null,
  canImport: false,
  imported: new Set(),
  dirty: false,
  running: false,
  preparing: false,
};
function newRegion(name = "Region 1", reference = null, moving = null) {
  return {
    id: newSectionId(),
    enabled: true,
    configured: false,
    subfolder: "",
    name,
    referenceBox: null,
    mergeChannels: false,
    reference,
    moving,
    landmarks: [],
    targets: new Map(),
    selected: null,
    nextId: 1,
  };
}
let current = newRegion();
let regions = [current];
const panes = {};
const format = (value) => value.toLocaleString("en-GB");
const status = (message) => {
  $("status").textContent = message;
};
const blankTarget = () => ({
  method: "landmarks",
  assigned: false,
  box: null,
  transform: "bspline",
  interpolation: "linear",
  points: [],
});
const target = () => current.targets.get(current.moving);
const getSlide = (side) => app.slides.get(current[side]);
const option = (value, text) => new Option(text, value);
function selectOptions(select, options, current) {
  if (
    select.options.length !== options.length ||
    options.some(
      (o, i) =>
        o.value !== select.options[i].value ||
        o.text !== select.options[i].text,
    )
  )
    select.replaceChildren(...options);
  if (select.value !== (current ?? "")) select.value = current ?? "";
  select.disabled = !options.some((o) => o.value);
}
async function request(path, body) {
  const init =
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Register-Session": app.token,
          },
          body: JSON.stringify(body),
        };
  const response = await fetch(path, init);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(
      error.error ||
        "The workstation could not complete the request (" +
          response.status +
          ").",
    );
  }
  return response.json();
}
function guard(action) {
  return async (...args) => {
    try {
      await action(...args);
    } catch (error) {
      status(error.message);
    }
  };
}
function sameSource(record, slide) {
  return (
    slide &&
    [
      "id",
      "width",
      "height",
      "dtype",
      "bytes",
      "signature",
      "channels",
      "mpp",
      "origin",
      "rgb",
    ].every((key) => JSON.stringify(record[key]) === JSON.stringify(slide[key]))
  );
}
function record(slide) {
  const { previews, planes, displayInfo, ...description } = slide;
  return description;
}
function resolveSavedSlide(saved) {
  if (!saved) return;
  const exact = app.slides.get(saved.id);
  if (sameSource(saved, exact)) return exact;
  const matches = [...app.slides.values()].filter(
    (s) =>
      s.series === saved.series &&
      s.path.split("/").pop() === saved.path?.split("/").pop() &&
      sameSource({ ...saved, id: s.id }, s),
  );
  if (matches.length === 1) return matches[0];
}
function activeTargets(region = current) {
  return [...region.targets].filter(
    ([, t]) =>
      t.assigned ||
      t.box ||
      t.points.length ||
      t.transform !== "bspline" ||
      t.interpolation !== "linear",
  );
}
function job(region = current, entries = activeTargets(region)) {
  return {
    schema: "pyramid-register/job/2",
    id: region.id,
    enabled: region.enabled,
    subfolder: region.subfolder.trim(),
    name: region.name,
    coordinates: "level-0-pixel-centres",
    reference: record(app.slides.get(region.reference)),
    referenceBox: region.referenceBox,
    mergeChannels: region.mergeChannels,
    landmarks: region.landmarks,
    targets: entries.map(([key, t]) => ({
      slide: record(app.slides.get(key)),
      ...t,
    })),
  };
}
function boxFor(side) {
  return side === "reference" ? current.referenceBox : target()?.box;
}
function fullBox(slide) {
  return [0, 0, slide.width, slide.height];
}
function validBox(box, slide) {
  return (
    Array.isArray(box) &&
    box.length === 4 &&
    box.every(Number.isSafeInteger) &&
    box[0] >= 0 &&
    box[1] >= 0 &&
    box[2] > 0 &&
    box[3] > 0 &&
    box[0] + box[2] <= slide.width &&
    box[1] + box[3] <= slide.height
  );
}
function insideBox(p, box) {
  return (
    box &&
    p[0] >= box[0] &&
    p[0] <= box[0] + box[2] - 1 &&
    p[1] >= box[1] &&
    p[1] <= box[1] + box[3] - 1
  );
}
function dirty() {
  app.dirty = true;
  render();
}
function discard(message) {
  return !app.dirty || window.confirm(message);
}
function chooseMoving(key) {
  current.moving = key;
  if (key && !current.targets.has(key)) current.targets.set(key, blankTarget());
  current.selected = null;
}
function updateSlides(keepViews = false) {
  for (const side of ["reference", "moving"]) {
    const slides = [...app.slides.values()].filter(
      (s) => side === "reference" || s.id !== current.reference,
    );
    selectOptions(
      panes[side].select,
      slides.length
        ? slides.map((s) =>
            option(
              s.id,
              s.path.includes("/")
                ? s.path.slice(0, s.path.lastIndexOf("/") + 1) + s.title
                : s.title,
            ),
          )
        : [option("", "Choose a slide")],
      current[side],
    );
    if (!keepViews || panes[side].slideId !== current[side]) openPane(side);
  }
  render();
}
function openWorkspace(doc, token = null) {
  if (
    doc.schema !== "pyramid-register/workspace/1" ||
    !Array.isArray(doc.slides)
  )
    throw Error("Choose a ImageAlignToolkit workspace JSON.");
  const slides = new Map();
  for (const slide of doc.slides) {
    if (
      !slide.id ||
      slides.has(slide.id) ||
      typeof slide.path !== "string" ||
      typeof slide.title !== "string" ||
      ![slide.width, slide.height].every(
        (v) => Number.isSafeInteger(v) && v > 0,
      ) ||
      ![
        "uint8",
        "uint16",
        "int8",
        "int16",
        "int32",
        "float32",
        "float64",
      ].includes(slide.dtype) ||
      !Array.isArray(slide.channels) ||
      !slide.channels.length ||
      (!token &&
        (!Array.isArray(slide.previews) ||
          slide.previews.length !== (slide.rgb ? 1 : slide.channels.length) ||
          !slide.previews.every(
            (v) =>
              typeof v === "string" && v.startsWith("data:image/jpeg;base64,"),
          )))
    ) {
      throw Error(
        "This workspace contains an invalid slide or a missing overview.",
      );
    }
    slides.set(slide.id, slide);
  }
  if (!discard("Replace the current workspace and discard unsaved landmarks?"))
    return;
  app.slides = slides;
  app.locations = doc.locations || {};
  app.valisWorker = Boolean(doc.valisWorker);
  experimentSettings.name = "Alignment experiment";
  experimentSettings.directory = "";
  app.runState = null;
  libraryKey = queueKey = "";
  app.canImport = Boolean(token && doc.slideImport);
  app.imported.clear();
  for (const pane of Object.values(panes)) {
    pane.displays.clear();
    pane.dataSlide = null;
    pane.lastState = null;
    pane.el.querySelector(".retain").checked = true;
  }
  current = newRegion("Region 1", doc.slides[0]?.id ?? null);
  regions = [current];
  app.token = token;
  app.output = doc.output;
  app.running = false;
  app.dirty = false;
  chooseMoving(doc.slides[1]?.id ?? null);
  app.workspaceName = doc.name;
  $("sessionMode").textContent = token ? "Workstation" : "Portable overviews";
  $("jobStatus").textContent = token
    ? "Destination · " + doc.output
    : "Save the job to run on the compute server.";
  $("jobProgress").hidden = true;
  updateSlides();
  status(
    [slides.size + " slides available", ...(doc.warnings || [])].join("\n"),
  );
}
function parseRegion(data, index) {
  const legacy = data.schema === "pyramid-register/job/1";
  const reference = resolveSavedSlide(data.reference);
  if (
    (!legacy && data.schema !== "pyramid-register/job/2") ||
    data.coordinates !== "level-0-pixel-centres" ||
    !reference
  )
    throw Error("Open the workspace that contains this job’s reference slide.");
  if ("mergeChannels" in data && typeof data.mergeChannels !== "boolean")
    throw Error("Invalid merged OME-TIFF setting.");
  const validPoint = (p, slide) =>
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    p[0] >= 0 &&
    p[1] >= 0 &&
    p[0] <= slide.width - 1 &&
    p[1] <= slide.height - 1;
  const referenceBox = legacy ? fullBox(data.reference) : data.referenceBox;
  if (referenceBox !== null && !validBox(referenceBox, data.reference))
    throw Error("Invalid reference box.");
  const ids = new Set(),
    targets = new Map();
  if (!Array.isArray(data.landmarks) || !Array.isArray(data.targets))
    throw Error("Invalid landmark job.");
  for (const row of data.landmarks) {
    if (
      !Number.isSafeInteger(row.id) ||
      row.id < 1 ||
      ids.has(row.id) ||
      !validPoint(row.point, data.reference) ||
      !insideBox(row.point, referenceBox)
    )
      throw Error("Invalid reference landmark.");
    ids.add(row.id);
  }
  for (const t of data.targets) {
    const slide = resolveSavedSlide(t.slide),
      matched = new Set();
    if (!slide || slide.id === reference.id || targets.has(slide.id))
      throw Error("A moving slide is missing, different or duplicated.");
    if (
      !Object.hasOwn(registrationMethods, t.method ?? "landmarks") ||
      !Object.hasOwn(minima, t.transform) ||
      !["linear", "nearest"].includes(t.interpolation) ||
      !Array.isArray(t.points)
    )
      throw Error("Unknown registration settings.");
    const box = legacy ? fullBox(slide) : t.box;
    if (box !== null && !validBox(box, slide))
      throw Error("Invalid moving box.");
    for (const p of t.points) {
      if (
        !ids.has(p.id) ||
        matched.has(p.id) ||
        !validPoint(p.point, slide) ||
        !insideBox(p.point, box)
      )
        throw Error("Invalid moving landmark.");
      matched.add(p.id);
    }
    for (const [key, source] of [
      ["referenceChannel", reference],
      ["movingChannel", slide],
    ]) {
      const value = t[key];
      if (
        value != null &&
        (!Number.isInteger(value) ||
          value < 0 ||
          (source.rgb && value !== 0) ||
          value >= source.channels.length)
      )
        throw Error("Invalid registration channel.");
    }
    targets.set(slide.id, {
      method: t.method ?? "landmarks",
      referenceChannel: t.referenceChannel,
      movingChannel: t.movingChannel,
      assigned: true,
      box,
      points: t.points,
      transform: t.transform,
      interpolation: t.interpolation,
    });
  }
  const name = legacy ? "Region " + (index + 1) : data.name;
  if (typeof name !== "string" || !name.trim())
    throw Error("Missing region name.");
  const region = newRegion(name, reference.id);
  region.configured = true;
  if (data.id !== undefined) {
    if (typeof data.id !== "string" || !data.id)
      throw Error("Invalid section identifier.");
    region.id = data.id;
  }
  if (data.enabled !== undefined && typeof data.enabled !== "boolean")
    throw Error("Invalid queue inclusion setting.");
  if (data.subfolder !== undefined && typeof data.subfolder !== "string")
    throw Error("Invalid section output folder.");
  region.enabled = data.enabled ?? true;
  region.subfolder = data.subfolder ?? "";
  region.mergeChannels = data.mergeChannels ?? false;
  region.referenceBox = referenceBox;
  region.landmarks = data.landmarks;
  region.targets = targets;
  region.nextId = Math.max(0, ...ids) + 1;
  region.moving =
    [...targets.keys()][0] ??
    [...app.slides.keys()].find((k) => k !== region.reference) ??
    null;
  if (region.moving && !targets.has(region.moving))
    targets.set(region.moving, blankTarget());
  return region;
}
async function loadJob(data) {
  const experiment = data.schema === experimentSchema;
  const jobs =
    experiment || data.schema === "pyramid-register/batch/1"
      ? data.jobs
      : [data];
  if (!Array.isArray(jobs) || (!experiment && !jobs.length))
    throw Error("Choose a saved alignment experiment or landmark job.");
  if (
    experiment &&
    (typeof data.name !== "string" ||
      typeof (data.output?.directory ?? "") !== "string")
  )
    throw Error("Invalid experiment settings.");
  if (!discard("Replace the current unsaved experiment?")) return;
  const session = app.token;
  if (experiment && session && Array.isArray(data.sources)) {
    const missing = data.sources.filter(
      (entry) =>
        !resolveSavedSlide(entry.slide) &&
        typeof entry.location === "string" &&
        entry.location,
    );
    if (missing.length) {
      const added = await request("/api/add-slides", {
        mode: "paths",
        paths: [...new Set(missing.map((s) => s.location))],
      });
      if (session !== app.token) return;
      for (const slide of added.slides) app.slides.set(slide.id, slide);
      Object.assign(app.locations, added.locations);
      updateSlides(true);
    }
  }
  const loaded = jobs.map(parseRegion);
  if (new Set(loaded.map((r) => r.id)).size !== loaded.length)
    throw Error("Duplicate section identifiers in the experiment.");
  experimentSettings.name = experiment ? data.name : "Alignment experiment";
  experimentSettings.directory = experiment
    ? (data.output?.directory ?? "")
    : "";
  if (!loaded.length) {
    const [reference, moving] = app.slides.keys();
    loaded.push(newRegion("Region 1", reference, moving));
  }
  regions = loaded;
  queueKey = "";
  current = regions[0];
  chooseMoving(current.moving);
  if (data.viewers) restoreViewers(data.viewers);
  app.dirty = false;
  updateSlides();
  showStep("queue", true);
  status("Experiment restored.");
}
function savedViewers() {
  return Object.fromEntries(
    Object.entries(panes).map(([side, pane]) => [
      side,
      {
        retain: pane.el.querySelector(".retain").checked,
        slides: [...pane.displays].map(([id, s]) => ({
          slide: record(app.slides.get(id)),
          dtype: s.dtype,
          selected: s.selected,
          mode: s.mode,
          linked: s.linked,
          full: s.full,
          layers: s.layers.map(({ colour, enabled, low, high }) => ({
            colour,
            enabled,
            low,
            high,
          })),
        })),
      },
    ]),
  );
}
function saveJob() {
  const blob = new Blob([JSON.stringify(experimentDocument(), null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download =
    (experimentSettings.name.trim().replace(/[^\p{L}\p{N}_-]+/gu, "-") ||
      "alignment") + ".experiment.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  app.dirty = false;
  status("Experiment saved.");
}
function restoreViewers(viewers) {
  for (const [side, pane] of Object.entries(panes)) {
    pane.displays.clear();
    pane.lastState = null;
    const saved = viewers[side];
    pane.el.querySelector(".retain").checked = saved?.retain !== false;
    for (const settings of Array.isArray(saved?.slides) ? saved.slides : []) {
      const slide = resolveSavedSlide(settings.slide);
      if (
        !slide ||
        !Array.isArray(settings.layers) ||
        settings.layers.length !== slide.channels.length ||
        !settings.layers.every(
          (l) =>
            l &&
            /^#[0-9a-f]{6}$/i.test(l.colour) &&
            typeof l.enabled === "boolean" &&
            Number.isFinite(l.low) &&
            Number.isFinite(l.high) &&
            l.low < l.high,
        ) ||
        !["composite", "colour", "grayscale"].includes(settings.mode) ||
        !Number.isInteger(settings.selected) ||
        settings.selected < 0 ||
        settings.selected >= slide.channels.length
      )
        continue;
      if (![slide.dtype, "preview8"].includes(settings.dtype)) continue;
      const layers = settings.layers.map(
        ({ colour, low, high, enabled }, i) => {
          const detected = channelColour(slide, i);
          return {
            name: slide.channels[i],
            automatic: detected.colour,
            basis: detected.basis,
            colour,
            low,
            high,
            enabled,
          };
        },
      );
      pane.displays.set(slide.id, {
        dtype: settings.dtype,
        layers,
        kind: slide.rgb ? "rgb" : "planes",
        selected: settings.selected,
        mode: settings.mode,
        linked: slide.rgb && settings.linked === true,
        full: settings.full === true,
        undo: null,
      });
    }
  }
}
function buildPane(side) {
  const el = $("pane").content.firstElementChild.cloneNode(true);
  const find = (sel) => el.querySelector(sel);
  const reference = side === "reference";
  find("h3").textContent = reference ? "Reference slide" : "Moving slide";
  find("h4").textContent = reference
    ? "Open a slide workspace"
    : "Match the same feature";
  find(".welcome p").textContent = reference
    ? "Choose the overview file prepared from your slide folder."
    : "The moving slide will be resampled onto the reference grid.";
  find(".open").hidden = !reference;
  find(".open").onclick = () =>
    app.canImport ? $("addSlides").click() : $("workspaceFile").click();
  $("panes").append(el);
  const viewer = OpenSeadragon({
    element: find(".viewer"),
    showNavigationControl: false,
    drawer: "canvas",
    animationTime: 0.25,
    blendTime: 0.12,
    maxImageCacheCount: 150,
    imageLoaderLimit: 4,
    visibilityRatio: 0.2,
    maxZoomPixelRatio: 8,
    gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: false },
    gestureSettingsTouch: { clickToZoom: false, dblClickToZoom: false },
    keyboardNavEnabled: true,
  });
  const pane = {
    el,
    viewer,
    select: find(".slide-select"),
    channel: find(".channel"),
    channelSpec: "0",
    displays: new Map(),
    generation: 0,
    loaded: false,
  };
  pane.select.setAttribute(
    "aria-label",
    reference ? "Reference slide" : "Moving slide",
  );
  pane.channel.setAttribute("aria-label", side + " display channel");
  find(".retain").onchange = () => {
    app.dirty = true;
  };
  find(".display-settings").setAttribute(
    "aria-label",
    side + " image and channels",
  );
  const surface = find(".box-drawing");
  find(".draw-box").onclick = () => {
    const begin = surface.hidden;
    for (const other of Object.values(panes)) cancelDrawing(other);
    surface.hidden = !begin;
    render();
  };
  find(".edit-box").onclick = () => editBounds(side);
  find(".fit-box").onclick = () => fitBox(side);
  surface.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const box = surface.getBoundingClientRect();
    const start = slidePixel(
      side,
      new OpenSeadragon.Point(
        event.clientX - box.left,
        event.clientY - box.top,
      ),
    );
    if (!start) return;
    pane.start = start;
    surface.setPointerCapture(event.pointerId);
  };
  function dragBox(event) {
    const bounds = surface.getBoundingClientRect();
    const end = slidePixel(
      side,
      new OpenSeadragon.Point(
        event.clientX - bounds.left,
        event.clientY - bounds.top,
      ),
      true,
    );
    const [x, y] = pane.start;
    return [
      Math.min(x, end[0]),
      Math.min(y, end[1]),
      Math.abs(x - end[0]) + 1,
      Math.abs(y - end[1]) + 1,
    ];
  }
  surface.onpointermove = (event) => {
    if (!pane.start || !surface.hasPointerCapture(event.pointerId)) return;
    pane.draftBox = dragBox(event);
    drawMarkers(side);
  };
  surface.onpointerup = (event) => {
    if (!pane.start || !surface.hasPointerCapture(event.pointerId)) return;
    const box = dragBox(event);
    cancelDrawing(pane);
    if (box[2] === 1 && box[3] === 1)
      status("Drag between opposite corners to draw a box.");
    else applyBox(side, box);
    render();
  };
  surface.onpointercancel = () => {
    cancelDrawing(pane);
    render();
  };
  pane.select.onchange = () => {
    const key = pane.select.value;
    if (reference) {
      if (
        (current.referenceBox ||
          activeTargets().length ||
          current.landmarks.length) &&
        !window.confirm(
          "Changing this region’s reference clears its boxes and landmarks. Continue?",
        )
      ) {
        pane.select.value = current.reference;
        return;
      }
      current.reference = key;
      current.referenceBox = null;
      current.landmarks = [];
      current.targets = new Map();
      current.nextId = 1;
      chooseMoving(
        current.moving !== key
          ? current.moving
          : ([...app.slides.keys()].find((k) => k !== key) ?? null),
      );
      app.dirty = true;
      updateSlides();
    } else {
      chooseMoving(key);
      openPane("moving");
      render();
    }
  };
  viewer.addHandler("open", () => {
    pane.loaded = true;
    render();
  });
  viewer.addHandler("open-failed", () =>
    status(
      "Could not open this slide. Check the workspace and reader messages.",
    ),
  );
  viewer.addHandler("tile-load-failed", (event) => {
    if (event.message !== "Image load aborted")
      status(
        "A slide tile could not be read. Check its companion files and the workstation connection.",
      );
  });
  viewer.addHandler("canvas-click", (event) => {
    if (!event.quick || !pane.loaded) return;
    event.preventDefaultAction = true;
    clickPane(side, event.position);
  });
  find(".viewer").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && pane.loaded) {
      event.preventDefault();
      clickPane(
        side,
        new OpenSeadragon.Point(
          viewer.container.clientWidth / 2,
          viewer.container.clientHeight / 2,
        ),
      );
    }
  });
  for (const button of el.querySelectorAll("[data-zoom],[data-mag]"))
    button.onclick = guard(async () => {
      if (!pane.loaded) return;
      const zoom = button.dataset.zoom;
      const slide = getSlide(side),
        vp = viewer.viewport;
      if (zoom === "expand") {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await el.requestFullscreen();
      } else if (zoom === "rotate")
        vp.setRotation((vp.getRotation() + 90) % 360);
      else if (zoom === "native" || button.dataset.mag) {
        const item = viewer.world.getItemAt(0);
        const mpp = slide.mpp[Math.abs(Math.round(vp.getRotation() / 90)) % 2];
        const pitch = referencePitch(slide);
        const ratio =
          zoom === "native" ? 1 : (Number(button.dataset.mag) * mpp) / pitch;
        vp.zoomTo(
          item.imageToViewportZoom(
            (ratio * slide.width) / item.getContentSize().x,
          ),
        );
      } else if (zoom === "fit") viewer.viewport.goHome();
      else {
        viewer.viewport.zoomBy(Number(zoom));
        viewer.viewport.applyConstraints();
      }
    });
  return pane;
}
function referencePitch(slide) {
  if (slide.objective > 0 && slide.mpp[0] > 0)
    return slide.objective * slide.mpp[0];
  return slide.path.toLowerCase().endsWith(".vsi") &&
    slide.dtype === "uint16" &&
    !slide.rgb
    ? 6.5
    : 10;
}
async function openPane(side, retain = false) {
  const pane = panes[side],
    slide = getSlide(side),
    el = pane.el;
  if (activeStep !== "editor") {
    pane.needsOpen = true;
    pane.loaded = false;
    pane.generation++;
    return;
  }
  pane.needsOpen = false;
  if (!retain) pane.savedView = null;
  else if (pane.loaded) {
    const vp = pane.viewer.viewport;
    pane.savedView = {
      center: vp.getCenter(true),
      zoom: vp.getZoom(true),
      rotation: vp.getRotation(),
    };
  }
  const savedView = pane.savedView;
  pane.loaded = false;
  cancelDrawing(pane);
  pane.viewer.close();
  const generation = ++pane.generation;
  pane.slideId = slide?.id ?? null;
  el.querySelector(".welcome").hidden = !!slide;
  if (!slide && side === "reference") {
    el.querySelector(".welcome h4").textContent = app.canImport
      ? "Add your first slide"
      : "Open a slide workspace";
    el.querySelector(".welcome p").textContent = app.canImport
      ? "Choose scanner files or a folder on the workstation."
      : "Choose the overview file prepared from your slide folder.";
    el.querySelector(".open").textContent = app.canImport
      ? "Add slides"
      : "Open overview JSON";
  }
  el.querySelector(".zoom").hidden = !slide;
  el.querySelector(".size").textContent = slide
    ? format(slide.width) + " × " + format(slide.height) + " px"
    : "No slide selected";
  if (!retain) {
    el.querySelector(".display-settings").hidden = true;
    el.querySelector(".view-mode").textContent = slide
      ? "Loading display…"
      : "";
  }
  if (!slide) return;
  for (const b of el.querySelectorAll("[data-mag]")) {
    b.disabled = !slide.mpp?.every((v) => v > 0);
    b.title = b.disabled
      ? "Pixel calibration unavailable"
      : b.dataset.mag +
        "× nominal display magnification · " +
        (referencePitch(slide) / Number(b.dataset.mag)).toPrecision(3) +
        " µm per screen pixel";
  }
  if (pane.dataSlide !== slide) {
    pane.dataSlide = slide;
    pane.dataPromise = loadDisplayData(slide, !!app.token);
  }
  let data;
  try {
    data = await pane.dataPromise;
  } catch (error) {
    if (generation === pane.generation) {
      pane.dataSlide = null;
      el.querySelector(".view-mode").textContent = "Display unavailable";
      status(error.message);
      render();
    }
    return;
  }
  if (generation !== pane.generation) return;
  let state = pane.displays.get(slide.id);
  if (state && state.dtype !== (data.legacy ? "preview8" : slide.dtype)) {
    // Colours and visibility carry across legacy JPEG and native overviews.
    // Black and white points must use the destination intensity scale.
    const defaults = makeDisplay(slide, data);
    state.layers.forEach((l, i) => {
      l.low = defaults.layers[i].low;
      l.high = defaults.layers[i].high;
    });
    state.dtype = defaults.dtype;
    state.undo = null;
  }
  if (!state) {
    state = makeDisplay(slide, data);
    if (el.querySelector(".retain").checked)
      retainChannels(state, pane.lastState);
    pane.displays.set(slide.id, state);
  }
  if (!retain || pane.lastState !== state)
    setupChannelControls(pane, slide, data, state, () => openPane(side, true));
  pane.lastState = state;
  const layers = visibleLayers(state);
  pane.channelSpec = "v1:" + JSON.stringify(layers);
  let source;
  if (app.token) {
    source = new OpenSeadragon.TileSource({
      width: slide.width,
      height: slide.height,
      tileSize: 256,
      tileOverlap: 0,
      minLevel: 0,
    });
    const query = new URLSearchParams({
      id: slide.id,
      c: pane.channelSpec,
    }).toString();
    source.getTileUrl = (level, x, y) =>
      "/api/tile?" + query + "&level=" + level + "&x=" + x + "&y=" + y;
  } else {
    let url;
    try {
      url = portableDisplay(data, layers);
    } catch {
      if (generation === pane.generation)
        status("Could not render the slide overview.");
      return;
    }
    if (generation !== pane.generation) return;
    source = {
      type: "image",
      url,
      buildPyramid: false,
    };
  }
  if (savedView)
    pane.viewer.addOnceHandler("open", () => {
      if (generation !== pane.generation) return;
      const vp = pane.viewer.viewport;
      vp.setRotation(savedView.rotation, true);
      vp.zoomTo(savedView.zoom, null, true);
      vp.panTo(savedView.center, true);
    });
  else if (boxFor(side))
    pane.viewer.addOnceHandler(
      "open",
      () => generation === pane.generation && fitBox(side, true),
    );
  pane.viewer.open(source);
}
function cancelDrawing(pane) {
  pane.start = null;
  pane.draftBox = null;
  pane.el.querySelector(".box-drawing").hidden = true;
}
function slidePixel(side, pixel, clamp = false) {
  const pane = panes[side],
    slide = getSlide(side),
    image = pane.viewer.world.getItemAt(0);
  const size = image.getContentSize();
  const loc = image.viewportToImageCoordinates(
    pane.viewer.viewport.pointFromPixel(pixel, true),
  );
  const x = Math.floor((loc.x * slide.width) / size.x),
    y = Math.floor((loc.y * slide.height) / size.y);
  if (!clamp && (x < 0 || y < 0 || x >= slide.width || y >= slide.height))
    return null;
  return [
    Math.max(0, Math.min(x, slide.width - 1)),
    Math.max(0, Math.min(y, slide.height - 1)),
  ];
}
function boxRect(side, box) {
  const [x, y, w, h] = box,
    a = position(side, [x - 0.5, y - 0.5]),
    b = position(side, [x + w - 0.5, y + h - 0.5]);
  return new OpenSeadragon.Rect(a.x, a.y, b.x - a.x, b.y - a.y);
}
function fitBox(side, immediate = false) {
  const box = boxFor(side),
    pane = panes[side];
  if (box && pane.viewer.world.getItemAt(0)) {
    const rect = boxRect(side, box);
    const marginX = rect.width * 0.04,
      marginY = rect.height * 0.04;
    pane.viewer.viewport.fitBounds(
      new OpenSeadragon.Rect(
        rect.x - marginX,
        rect.y - marginY,
        rect.width + 2 * marginX,
        rect.height + 2 * marginY,
      ),
      immediate,
    );
  }
}
function applyBox(side, box) {
  const slide = getSlide(side);
  const outside = observations(side).find((p) => !insideBox(p.point, box));
  const message = !validBox(box, slide)
    ? "Enter a positive box within the slide dimensions."
    : outside
      ? "This box excludes P" +
        outside.id +
        ". Move or remove that point first."
      : "";
  if (message) {
    status(message);
    return message;
  }
  if (side === "reference") current.referenceBox = box;
  else target().box = box;
  dirty();
  fitBox(side);
  status(
    (side === "reference" ? "Reference" : "Moving") +
      " box set for " +
      current.name +
      ".",
  );
  return "";
}
let boundsSide;
function fillBounds(box) {
  ["x", "y", "w", "h"].forEach((name, i) => {
    $("boundsForm").elements[name].value = box?.[i] ?? "";
  });
}
function editBounds(side) {
  cancelDrawing(panes[side]);
  render();
  boundsSide = side;
  $("boundsTitle").textContent =
    side === "reference" ? "Reference box" : "Moving box";
  $("excludeMoving").hidden =
    side !== "moving" || !activeTargets().some(([id]) => id === current.moving);
  $("boxError").textContent = "";
  fillBounds(boxFor(side));
  $("boundsDialog").showModal();
}
function position(side, point) {
  const slide = getSlide(side),
    image = panes[side].viewer.world.getItemAt(0),
    size = image.getContentSize();
  return image.imageToViewportCoordinates(
    ((point[0] + 0.5) * size.x) / slide.width,
    ((point[1] + 0.5) * size.y) / slide.height,
  );
}
function observations(side) {
  return side === "reference" ? current.landmarks : (target()?.points ?? []);
}
function drawMarkers(side) {
  const pane = panes[side];
  pane.viewer.clearOverlays();
  if (!pane.loaded || !pane.viewer.world.getItemAt(0)) return;
  const box = pane.draftBox || boxFor(side);
  if (box) {
    const outline = document.createElement("div");
    outline.className = "box-outline " + side + (pane.draftBox ? " draft" : "");
    pane.viewer.addOverlay({ element: outline, location: boxRect(side, box) });
  }
  for (const p of observations(side)) {
    const marker = document.createElement("span");
    marker.className = [
      "marker",
      side,
      p.id === current.selected ? "selected" : "",
    ].join(" ");
    marker.textContent = p.id;
    pane.viewer.addOverlay({
      element: marker,
      location: position(side, p.point),
      placement: OpenSeadragon.Placement.CENTER,
      checkResize: false,
    });
  }
}
function clickPane(side, pixel) {
  const pane = panes[side],
    slide = getSlide(side),
    image = pane.viewer.world.getItemAt(0);
  if (!slide || !image || !target()) return;
  const viewport = pane.viewer.viewport;
  if (!current.referenceBox || !target().box) {
    status("Set a box on each slide before placing matching landmarks.");
    return;
  }
  for (const row of observations(side)) {
    if (
      viewport
        .pixelFromPoint(position(side, row.point), true)
        .distanceTo(pixel) < 11
    ) {
      current.selected = row.id;
      render();
      return;
    }
  }
  const point = slidePixel(side, pixel);
  if (!point || !insideBox(point, boxFor(side))) {
    status("Place the landmark inside the " + side + " box.");
    return;
  }
  if (side === "reference") {
    if (current.selected === null) {
      const id = current.nextId++;
      current.landmarks.push({ id, point });
      current.selected = id;
    } else
      current.landmarks.find((p) => p.id === current.selected).point = point;
  } else {
    if (current.selected === null) {
      status("Select or place a reference landmark first.");
      return;
    }
    const row = target().points.find((p) => p.id === current.selected);
    if (row) row.point = point;
    else target().points.push({ id: current.selected, point });
    current.selected = null;
  }
  dirty();
}
function mergedSampleBytes(slides) {
  const types = slides.map((s) => s.dtype);
  if (
    types.includes("float64") ||
    (types.includes("int32") && types.includes("float32"))
  )
    return 8;
  if (
    types.some((t) => t.endsWith("32")) ||
    (types.includes("uint16") && types.some((t) => t.startsWith("int")))
  )
    return 4;
  if (
    types.some((t) => t.endsWith("16")) ||
    (types.includes("uint8") && types.includes("int8"))
  )
    return 2;
  return 1;
}
function render() {
  const t = target(),
    paired = t?.points.length ?? 0,
    needed = t ? minimumPairs(t) : minima.bspline;
  selectOptions(
    $("regionList"),
    regions.map((r, i) => option(String(i), r.name)),
    String(regions.indexOf(current)),
  );
  $("regionList").disabled = regions.length < 2;
  $("addRegion").disabled = app.slides.size < 2;
  $("renameRegion").disabled = !current.reference;
  $("removeRegion").disabled = !hasSection(current);
  for (const side of ["reference", "moving"]) {
    const pane = panes[side],
      box = boxFor(side),
      el = pane.el;
    el.querySelector(".draw-box").disabled = el.querySelector(
      ".edit-box",
    ).disabled = !pane.loaded;
    el.querySelector(".draw-box").textContent = el.querySelector(".box-drawing")
      .hidden
      ? box
        ? "Redraw box"
        : "Draw box"
      : "Cancel drawing";
    el.querySelector(".fit-box").disabled = !box || !pane.loaded;
    el.querySelector(".box-summary").textContent = box
      ? format(box[2]) +
        " × " +
        format(box[3]) +
        " px · at " +
        format(box[0]) +
        ", " +
        format(box[1])
      : "No box selected";
  }
  $("rows").replaceChildren();
  for (const p of current.landmarks) {
    const row = $("rows").insertRow(),
      select = document.createElement("button");
    select.textContent = "P" + p.id;
    select.setAttribute("aria-label", "Select landmark " + p.id);
    select.setAttribute("aria-pressed", String(p.id === current.selected));
    select.onclick = () => {
      current.selected = p.id;
      render();
    };
    row.classList.toggle("selected", p.id === current.selected);
    row.insertCell().append(select);
    row.insertCell().textContent = p.point.join(", ");
    row.insertCell().textContent =
      t?.points.find((q) => q.id === p.id)?.point.join(", ") ?? "—";
  }
  $("emptyPoints").hidden = !!current.landmarks.length;
  $("pairCount").textContent = paired + " paired";
  $("newPoint").disabled = !t || current.selected === null;
  $("deletePoint").disabled = current.selected === null;
  $("removeMatch").disabled = !t?.points.some((p) => p.id === current.selected);
  $("saveJob").disabled = !getSlide("reference");
  $("mergeChannels").checked = current.mergeChannels;
  $("mergeChannels").disabled = !getSlide("reference");
  $("mergeNote").hidden = !current.mergeChannels;
  $("mergeNote").textContent =
    "Includes every reference and aligned moving channel, including channels hidden in the viewers.";
  $("loadJob").disabled = !app.token && !app.slides.size;
  $("transform").disabled = $("interpolation").disabled = !t;
  $("transform").value = t?.transform ?? "bspline";
  $("interpolation").value = t?.interpolation ?? "linear";
  $("readiness").hidden = !needed;
  $("readiness").max = needed || 1;
  $("readiness").value = Math.min(paired, needed);
  $("needed").textContent =
    t?.method?.startsWith("valis-") && app.token && !app.valisWorker
      ? "Set up the optional VALIS worker to preview this fit"
      : !needed
        ? "Automatic matching uses the two selected boxes"
        : paired >= needed
          ? "Ready to fit"
          : needed -
            paired +
            " more " +
            (needed - paired === 1 ? "pair" : "pairs") +
            " needed";
  $("preview").disabled =
    !app.token ||
    !panes.reference.loaded ||
    !panes.moving.loaded ||
    !current.referenceBox ||
    !t?.box ||
    (t.method?.startsWith("valis-") && !app.valisWorker) ||
    paired < needed ||
    app.preparing;
  $("preview").title = app.token
    ? ""
    : "Alignment preview is available in a workstation session";
  const issues = [],
    links = [];
  let count = 0,
    bytes = 0;
  const jobs = sectionJobs();
  const included = jobs.filter((r) => r.enabled);
  for (const r of included) {
    const entries = activeTargets(r);
    const issue = (msg, key) => {
      issues.push(msg);
      const b = document.createElement("button");
      b.textContent = r.name + " · " + msg;
      b.onclick = () => {
        editPair(r, key);
      };
      links.push(b);
    };
    for (const item of sectionIssues(r))
      issue(
        (item.id ? app.slides.get(item.id).title + " · " : "") + item.message,
        item.id,
      );
    const problem = folderProblem(r, jobs);
    if (problem) {
      issues.push(problem);
      const b = node("button", r.name + " · " + problem);
      b.onclick = () => {
        current = r;
        updateSlides();
        $("sectionFolder").focus();
      };
      links.push(b);
    }
    count += entries.length;
    if (r.referenceBox && entries.length) {
      const sources = [r.reference, ...entries.map(([id]) => id)].map((key) =>
        app.slides.get(key),
      );
      const pixels = r.referenceBox[2] * r.referenceBox[3];
      const mergedBytes = r.mergeChannels ? mergedSampleBytes(sources) : 0;
      for (const s of sources) {
        bytes +=
          pixels *
          s.channels.length *
          (Number(s.dtype.match(/\d+$/)[0]) / 8 + mergedBytes);
      }
    }
  }
  $("run").disabled =
    !app.token ||
    app.running ||
    !included.length ||
    !!issues.length ||
    !experimentSettings.name.trim();
  $("incomplete").replaceChildren(...links);
  $("targetCount").textContent = count;
  $("baseSize").textContent = bytes
    ? bytes >= 2 ** 30
      ? (bytes / 2 ** 30).toFixed(1) + " GiB"
      : (bytes / 2 ** 20).toFixed(1) + " MiB"
    : "—";
  $("instruction").textContent = !t
    ? app.canImport
      ? "Add slides to choose a reference and a moving slide."
      : app.slides.size
        ? "Open a workspace with at least two slides."
        : "Open a workspace to start placing landmarks."
    : Object.values(panes).some(
          (p) => !p.el.querySelector(".box-drawing").hidden,
        )
      ? "Drag between opposite corners of the tissue region. Press Escape to cancel."
      : !current.referenceBox || !t.box
        ? "Draw a box around the corresponding tissue on each slide."
        : !needed
          ? "Preview the automatic fit. Choose the matching channels in Registration & output."
          : current.selected === null
            ? "Place a reference point or select an existing landmark."
            : "P" +
              current.selected +
              " selected. Click the moving match, or reposition the reference.";
  for (const side of ["reference", "moving"]) drawMarkers(side);
  renderWorkflow();
}
async function showPreview() {
  const region = current,
    moving = current.moving;
  const payload = () => ({
    job: job(current, [[current.moving, target()]]),
    channel: panes.moving.channelSpec,
    referenceChannel: panes.reference.channelSpec,
  });
  const requested = payload(),
    snapshot = JSON.stringify(requested);
  app.preparing = true;
  render();
  status("Computing the aligned overview…");
  try {
    const over = await request("/api/preview", requested);
    if (
      current !== region ||
      current.moving !== moving ||
      JSON.stringify(payload()) !== snapshot
    ) {
      status(
        "The region changed. Preview it again to see the current alignment.",
      );
      return;
    }
    $("underlay").src = over.referenceUrl;
    $("overlay").src = over.url;
    const summary = [];
    if (over.inliers)
      summary.push(
        "VALIS · " +
          over.inliers +
          " feature matches · RMS " +
          over.featureRmsOverviewPixels.toFixed(2) +
          " matching-image pixels.",
      );
    if (over.rmsMovingPixels != null) {
      const before = over.initialLandmarkRmsMovingPixels;
      summary.push(
        "Manual landmark RMS " +
          (before != null ? before.toFixed(2) + " → " : "") +
          over.rmsMovingPixels.toFixed(2) +
          " moving-slide pixels.",
      );
    }
    $("residual").textContent =
      summary.join(" ") + " Inspect shared tissue structures across the crop.";
    $("comparison").showModal();
    status("Alignment preview ready.");
  } finally {
    app.preparing = false;
    render();
  }
}
let pollTimer;
async function poll() {
  clearTimeout(pollTimer);
  const session = app.token;
  if (!session) return;
  let result;
  try {
    result = await request("/api/status");
  } catch {
    if (session === app.token) {
      $("jobStatus").textContent =
        "Reconnecting to the workstation for export status…";
      pollTimer = setTimeout(poll, 3000);
    }
    return;
  }
  if (session !== app.token) return;
  app.runState = result;
  app.running = result.status === "running";
  $("jobProgress").hidden = !app.running;
  if (app.running) {
    $("jobProgress").value = result.progress;
    $("jobStatus").textContent =
      result.label + " · " + Math.round(result.progress * 100) + "%";
    pollTimer = setTimeout(poll, 1400);
  } else if (result.status === "complete")
    $("jobStatus").textContent = "Saved to " + result.folder;
  else if (result.status === "partial")
    $("jobStatus").textContent = result.label + " · " + result.folder;
  else if (result.status === "failed")
    $("jobStatus").textContent = "Export failed. " + result.error;
  else $("jobStatus").textContent = "";
  render();
}
async function run() {
  app.running = true;
  render();
  try {
    await request("/api/run", experimentDocument());
    await poll();
  } catch (error) {
    app.running = false;
    $("jobStatus").textContent = "Could not start the queue. " + error.message;
    render();
    throw error;
  }
}
for (const side of ["reference", "moving"]) panes[side] = buildPane(side);
$("mergeChannels").onchange = () => {
  current.mergeChannels = $("mergeChannels").checked;
  dirty();
};
$("regionList").onchange = () => {
  current = regions[Number($("regionList").value)];
  updateSlides();
};
$("removeRegion").onclick = () => removeSection(current);
$("renameRegion").onclick = () => {
  const name = window.prompt("Region name", current.name)?.trim();
  if (name) {
    current.name = name;
    current.configured = true;
    dirty();
  }
};
$("boundsForm").onsubmit = (event) => {
  event.preventDefault();
  const box = ["x", "y", "w", "h"].map(
    (key) => $("boundsForm").elements[key].valueAsNumber,
  );
  const error = applyBox(boundsSide, box);
  if (error) $("boxError").textContent = error;
  else $("boundsDialog").close();
};
$("cancelBox").onclick = () => $("boundsDialog").close();
$("excludeMoving").onclick = () => {
  if (
    target().points.length &&
    !window.confirm(
      "Remove this moving box and its matches from " + current.name + "?",
    )
  )
    return;
  current.targets.set(current.moving, blankTarget());
  current.selected = null;
  $("boundsDialog").close();
  dirty();
  panes.moving.viewer.viewport.goHome();
};
$("wholeBox").onclick = () => fillBounds(fullBox(getSlide(boundsSide)));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    for (const p of Object.values(panes)) cancelDrawing(p);
    render();
  }
});
initWorkflow();
updateSlides();
let importing = false;
$("addSlides").onclick = () => {
  $("importChoices").hidden = !app.canImport;
  if (!importing)
    $("importStatus").textContent = app.canImport
      ? ""
      : "Start the updated workstation launcher to open scanner files. For offline use, choose Open overview JSON.";
  $("importDialog").showModal();
};
$("closeImport").onclick = () => $("importDialog").close();
async function addSlides(mode) {
  if (!app.canImport || importing) return;
  const paths = $("sourcePaths")
    .value.split(/\r?\n/)
    .map((p) => p.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  if (mode === "paths" && !paths.length) {
    $("importStatus").textContent = "Enter a workstation file or folder path.";
    return;
  }
  const session = app.token;
  importing = true;
  const buttons = ["chooseFiles", "chooseFolder", "addPaths"].map($);
  buttons.forEach((b) => (b.disabled = true));
  $("importStatus").textContent =
    mode === "paths"
      ? "Reading slide metadata…"
      : "Choose slides on the workstation…";
  try {
    const result = await request(
      "/api/add-slides",
      mode === "paths" ? { mode, paths } : { mode },
    );
    if (session !== app.token) return;
    const chosen = result.slides;
    Object.assign(app.locations, result.locations);
    const pristine =
      regions.length === 1 &&
      !current.referenceBox &&
      !current.landmarks.length &&
      !activeTargets().length &&
      !app.dirty;
    const previous = [...app.imported];
    for (const slide of chosen) {
      app.slides.set(slide.id, slide);
      app.imported.add(slide.id);
    }
    if (chosen.length && pristine && previous.length < 2) {
      if (previous.length !== 1) current.reference = chosen[0].id;
      else current.reference = previous[0];
      current.targets.clear();
      chooseMoving(
        chosen.find((s) => s.id !== current.reference)?.id ??
          [...app.imported].find((id) => id !== current.reference) ??
          null,
      );
    } else if (chosen.length && !current.moving) {
      chooseMoving(chosen.find((s) => s.id !== current.reference)?.id ?? null);
    }
    updateSlides(true);
    const message = [
      chosen.length ? chosen.length + " slide(s) ready to select." : "",
      ...result.warnings,
    ]
      .filter(Boolean)
      .join("\n");
    $("importStatus").textContent = message;
    if (message) status(message);
    if (chosen.length) $("sourcePaths").value = "";
    if (!result.warnings.length) $("importDialog").close();
  } catch (error) {
    $("importStatus").textContent = error.message;
  } finally {
    importing = false;
    buttons.forEach((b) => (b.disabled = false));
  }
}
$("chooseFiles").onclick = () => addSlides("files");
$("chooseFolder").onclick = () => addSlides("folder");
$("addPaths").onclick = () => addSlides("paths");
$("openWorkspace").onclick = () => $("workspaceFile").click();
$("loadJob").onclick = () => $("jobFile").click();
for (const [input, load] of [
  ["workspaceFile", openWorkspace],
  ["jobFile", loadJob],
]) {
  $(input).onchange = guard(async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) await load(JSON.parse(await file.text()));
  });
}
$("saveJob").onclick = saveJob;
$("transform").onchange = () => {
  target().transform = $("transform").value;
  dirty();
};
$("interpolation").onchange = () => {
  target().interpolation = $("interpolation").value;
  dirty();
};
$("newPoint").onclick = () => {
  current.selected = null;
  render();
};
$("removeMatch").onclick = () => {
  target().points = target().points.filter((p) => p.id !== current.selected);
  dirty();
};
$("deletePoint").onclick = () => {
  const id = current.selected;
  const count = [...current.targets.values()].filter((t) =>
    t.points.some((p) => p.id === id),
  ).length;
  if (
    count > 1 &&
    !window.confirm(
      "Delete P" + id + " and its matches on " + count + " moving slides?",
    )
  )
    return;
  current.landmarks = current.landmarks.filter((p) => p.id !== id);
  for (const t of current.targets.values())
    t.points = t.points.filter((p) => p.id !== id);
  current.selected = null;
  dirty();
};
$("preview").onclick = guard(showPreview);
$("run").onclick = guard(run);
$("closePreview").onclick = () => $("comparison").close();
$("opacity").oninput = () => {
  $("overlay").style.opacity = $("opacity").value / 100;
  $("opacityText").value = $("opacity").value + "%";
};
window.addEventListener("beforeunload", (event) => {
  if (app.dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});
if (location.protocol !== "file:")
  (async () => {
    try {
      const doc = await request("/api/workspace");
      if (
        !doc.regionJobs ||
        !doc.slideImport ||
        !doc.displayControls ||
        !doc.experimentQueue
      ) {
        status(
          "Start the updated workstation launcher for experiment queues, or open an overview JSON.",
        );
        return;
      }
      openWorkspace(doc, doc.token);
      await poll();
    } catch (error) {
      status(
        "Open a portable workspace, or start the workstation service. " +
          error.message,
      );
    }
  })();
