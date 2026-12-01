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
  library: new Set(),
  token: null,
  canImport: false,
  dirty: false,
  running: false,
  preparing: false,
};
function newRegion(name = "Job 1", reference = null, moving = null) {
  const region = {
    id: newSectionId(),
    enabled: true,
    configured: false,
    subfolder: "",
    name,
    referenceBox: null,
    referenceLinkedImages: [],
    mergeChannels: false,
    outputLevels: null,
    sequenceMode: "reference",
    reference,
    moving,
    landmarks: [],
    targets: new Map(),
    protocols: [],
    selected: null,
    nextId: 1,
  };
  addProtocol(region);
  return region;
}
let current = newRegion();
let regions = [current];
const panes = {};
const format = (value) => value.toLocaleString("en-GB");
const status = (message) => {
  $("status").textContent = message;
};
const blankTarget = () => ({
  ...protocolDefaults,
  assigned: false,
  box: null,
  points: [],
  linkedImages: [],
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
            ...(app.operator?.id ? { "X-Usage-Session": app.operator.id } : {}),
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
    ].every(
      (key) =>
        JSON.stringify(record[key]) === JSON.stringify(slide[key]) ||
        (key === "mpp" &&
          slide.imagejSpacing &&
          !record.imagejSpacing &&
          JSON.stringify(record.mpp) === "[null,null]"),
    )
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
      t.transform !== protocolDefaults.transform ||
      t.interpolation !== "linear",
  );
}
function linksFor(region, ownerId) {
  return ownerId === region.reference
    ? region.referenceLinkedImages
    : region.targets.get(ownerId)?.linkedImages;
}
function imageAssignments(region) {
  return [region.reference, ...activeTargets(region).map(([id]) => id)]
    .filter(Boolean)
    .flatMap((id) => [{ id, includeInMerge: true }, ...linksFor(region, id)]);
}
function compatibleLinkGrid(owner, slide) {
  return (
    owner.width === slide.width &&
    owner.height === slide.height &&
    owner.origin.every((v, i) => v === slide.origin[i]) &&
    owner.mpp.every(
      (v, i) =>
        v == null ||
        slide.mpp[i] == null ||
        Math.abs(v - slide.mpp[i]) <= 1e-8 + 1e-5 * Math.abs(v),
    )
  );
}
function savedLinks(links) {
  return links.map(({ id, includeInMerge }) => ({
    slide: record(app.slides.get(id)),
    includeInMerge,
  }));
}
function unanchoredLandmarkIds(region, entries) {
  const anchorIds = new Set(region.landmarks.map((p) => p.id));
  const unanchored = new Set();
  for (const [, t] of entries)
    for (const { id } of t.points) if (!anchorIds.has(id)) unanchored.add(id);
  return [...unanchored];
}
function job(
  region = current,
  entries = activeTargets(region),
  { includeLinks = true } = {},
) {
  const linked =
    includeLinks &&
    (region.referenceLinkedImages.length ||
      entries.some(([, t]) => t.linkedImages.length));
  const unanchored = unanchoredLandmarkIds(region, entries);
  return {
    schema: linked ? "pyramid-register/job/3" : "pyramid-register/job/2",
    id: region.id,
    colour: region.colour,
    enabled: region.enabled,
    subfolder: region.subfolder.trim(),
    name: region.name,
    coordinates: "level-0-pixel-centres",
    reference: record(app.slides.get(region.reference)),
    referenceBox: region.referenceBox,
    ...(linked &&
      region.referenceLinkedImages.length && {
        referenceLinkedImages: savedLinks(region.referenceLinkedImages),
      }),
    mergeChannels: region.mergeChannels,
    outputLevels: region.outputLevels,
    sequenceMode: region.sequenceMode,
    protocols: region.protocols,
    ...(region.cycleDefaults && { cycleDefaults: true }),
    landmarks: region.landmarks,
    ...(unanchored.length && { unanchoredLandmarkIds: unanchored }),
    targets: entries.map(([key, { linkedImages, ...t }]) => ({
      slide: record(app.slides.get(key)),
      ...t,
      ...(linked &&
        linkedImages.length && { linkedImages: savedLinks(linkedImages) }),
    })),
  };
}
function boxFor(side) {
  return side === "reference" ? current.referenceBox : target()?.box;
}
// The fixed image of an adjacent link can be a moving image from the preceding round.
// Keep the job's reference separate because every export still uses its pixel grid.
function editorPrevious(side) {
  return side === "reference" ? previousRound(current, current.moving) : null;
}
function editorSlide(side) {
  const previous = editorPrevious(side);
  return previous ? app.slides.get(previous[0]) : getSlide(side);
}
function editorBox(side) {
  const previous = editorPrevious(side);
  return previous ? previous[1].box : boxFor(side);
}
function editorLevel(side) {
  const previous = editorPrevious(side);
  return previous ? previous[1].movingLevel : target()?.[side + "Level"];
}
function usesEditorLandmarks() {
  return !!target() && minimumPairs(target()) > 0;
}
function fullBox(slide) {
  return [0, 0, slide.width, slide.height];
}
function initialBox(slide) {
  return slide.levels?.length === 1 ? fullBox(slide) : null;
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

  current.selected = null;
  current.pointAction = null;
}
function updateSlides(keepViews = false) {
  for (const side of ["reference", "moving"]) {
    const slide = editorSlide(side);
    const label = slide ? slideLabel(slide) : "Unassigned";
    panes[side].name.textContent = label;
    panes[side].name.title = label;
    panes[side].el.querySelector("h3").textContent =
      side === "moving"
        ? "Moving image"
        : editorPrevious(side)
          ? "Fixed image · previous round"
          : "Fixed image · section reference";
    if (
      !keepViews ||
      panes[side].needsOpen ||
      panes[side].slideId !== (slide?.id ?? null) ||
      panes[side].detail !== editorLevel(side)
    )
      openPane(side);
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
  app.library = workspaceLibrary(slides, token);
  app.locations = doc.locations || {};
  app.valisWorker = Boolean(doc.valisWorker);
  app.resolutionSelection = !token || Boolean(doc.resolutionSelection);
  app.matchingWarningPixels = token ? doc.matchingWarningPixels : null;
  app.cyclicRegistration = !token || Boolean(doc.cyclicRegistration);
  app.curationLabels = !token || Boolean(doc.curationLabels);
  app.canImport = Boolean(token && doc.slideImport);
  app.importReview = Boolean(token && doc.importReview);
  app.scopedImport = Boolean(token && doc.scopedImport);
  app.folderBrowser = Boolean(token && doc.folderBrowser);
  app.linkedImages = !token || Boolean(doc.linkedImages);
  app.roundLandmarks = !token || Boolean(doc.roundLandmarks);
  app.runState = null;
  app.runMessage = "";
  app.stagedPreviews = Boolean(doc.stagedPreviews);
  resetPreview();
  updateActivity();
  experimentSettings.name = "Alignment experiment";
  experimentSettings.directory = "";
  resetSetup();
  queueKey = "";
  for (const pane of Object.values(panes)) {
    pane.displays.clear();
    pane.pointsLocked = false;
    pane.dataSlide = null;
    pane.lastState = null;
    pane.el.querySelector(".retain").checked = true;
  }
  current = newRegion("Job 1");
  regions = [current];
  app.token = token;
  openOperatorSession(token, doc.operatorSessions);
  app.output = doc.output;
  app.running = false;
  app.dirty = false;

  app.workspaceName = slides.size ? doc.name : "Slide workspace";
  $("sessionMode").textContent = token ? "Workstation" : "Portable overviews";
  $("jobStatus").textContent = token
    ? "Destination · " + doc.output
    : "Save the job to run on the compute server.";
  $("jobProgress").hidden = true;
  updateSlides();
  status(
    [
      app.library.size +
        (app.library.size === 1 ? " image in library" : " images in library"),
      ...(doc.warnings || []),
    ].join("\n"),
  );
}
function parseRegion(data, index, legacyVariants) {
  const legacy = data.schema === "pyramid-register/job/1";
  const reference = resolveSavedSlide(data.reference);
  if (
    (!legacy &&
      !["pyramid-register/job/2", "pyramid-register/job/3"].includes(
        data.schema,
      )) ||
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
  const referenceBox = legacy
    ? fullBox(reference)
    : (data.referenceBox ?? initialBox(reference));
  if (referenceBox !== null && !validBox(referenceBox, data.reference))
    throw Error("Invalid reference box.");
  const ids = new Set(),
    targets = new Map();
  if (!Array.isArray(data.landmarks) || !Array.isArray(data.targets))
    throw Error("Invalid landmark job.");
  const used = new Set([reference.id]);
  function readLinks(links = [], owner) {
    if (
      !Array.isArray(links) ||
      (links.length && data.schema !== "pyramid-register/job/3")
    )
      throw Error("Invalid linked image list or job version.");
    return links.map((entry) => {
      const slide = resolveSavedSlide(entry?.slide);
      if (
        !slide ||
        used.has(slide.id) ||
        typeof entry.includeInMerge !== "boolean" ||
        !compatibleLinkGrid(owner, slide)
      )
        throw Error(
          "A linked image is missing, duplicated or has a different pixel grid from " +
            slideLabel(owner) +
            ".",
        );
      used.add(slide.id);
      return { id: slide.id, includeInMerge: entry.includeInMerge };
    });
  }
  const referenceLinkedImages = readLinks(
    data.referenceLinkedImages,
    reference,
  );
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
  const unanchored = data.unanchoredLandmarkIds ?? [];
  if (!Array.isArray(unanchored)) throw Error("Invalid round landmark IDs.");
  for (const id of unanchored) {
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id))
      throw Error("Invalid round landmark ID.");
    ids.add(id);
  }
  for (const t of data.targets) {
    const slide = resolveSavedSlide(t.slide),
      matched = new Set();
    if (!slide || used.has(slide.id))
      throw Error("A moving slide is missing, different or duplicated.");
    used.add(slide.id);
    if (
      !Object.hasOwn(registrationMethods, t.method ?? "landmarks") ||
      !Object.hasOwn(minima, t.transform) ||
      !["linear", "nearest"].includes(t.interpolation) ||
      !Array.isArray(t.points)
    )
      throw Error("Unknown registration settings.");
    const box = legacy ? fullBox(slide) : (t.box ?? initialBox(slide));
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
    for (const [side, source] of [
      ["reference", reference],
      ["moving", slide],
    ]) {
      const level = t[side + "Level"];
      if (
        level != null &&
        (!app.resolutionSelection ||
          !Number.isInteger(level) ||
          level < 0 ||
          level >= (source.levels?.length ?? 0))
      )
        throw Error(
          "This workspace does not contain the selected " +
            side +
            " alignment level.",
        );
    }
    targets.set(slide.id, {
      protocolId: t.protocolId,
      reviewedPlan:
        typeof t.reviewedPlan === "string" ? t.reviewedPlan : undefined,
      method: t.method ?? "landmarks",
      referenceChannel: t.referenceChannel,
      movingChannel: t.movingChannel,
      referenceLevel: t.referenceLevel,
      movingLevel: t.movingLevel,
      assigned: true,
      linkedImages: readLinks(t.linkedImages, slide),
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
  region.colour = validJobColour(data.colour) ? data.colour : null;
  region.cycleDefaults = data.cycleDefaults === true;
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
  region.referenceLinkedImages = referenceLinkedImages;
  region.sequenceMode = data.sequenceMode ?? "reference";
  if (!["reference", "previous"].includes(region.sequenceMode))
    throw Error("Unknown cycle matching strategy.");
  region.outputLevels = data.outputLevels ?? null;
  if (
    region.outputLevels !== null &&
    (!app.resolutionSelection ||
      !Array.isArray(region.outputLevels) ||
      !validOutputLevels(region))
  )
    throw Error("Invalid saved output levels for the reference box.");
  region.landmarks = data.landmarks;
  region.targets = targets;
  restoreProtocols(region, data.protocols, legacyVariants);
  region.nextId = Math.max(0, ...ids) + 1;
  region.moving = [...targets.keys()][0] ?? null;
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
        rounds: missing.filter((s) => s.slide.cycleSources).map((s) => s.slide),
      });
      if (session !== app.token) return;
      for (const slide of added.slides) app.slides.set(slide.id, slide);
      Object.assign(app.locations, added.locations);
      updateSlides(true);
    }
  }
  const shared = experiment && data.sharedProtocols === true;
  const legacyVariants = shared ? new Map() : undefined;
  const loaded = jobs.map((doc, index) =>
    parseRegion(doc, index, legacyVariants),
  );
  const labels = savedLabels(data.sources, jobs);
  const library = experimentLibrary(data, loaded);
  const draft = experiment && data.setupDraft;
  if (
    draft &&
    (typeof draft.name !== "string" ||
      !draft.name.trim() ||
      draft.name.length > 120 ||
      typeof draft.cycleDefaults !== "boolean")
  )
    throw Error("Invalid draft section settings.");
  if (new Set(loaded.map((r) => r.id)).size !== loaded.length)
    throw Error("Duplicate section identifiers in the experiment.");
  if (draft || !loaded.length) {
    const region = newRegion(draft?.name || "Job 1");
    if (validJobColour(draft?.colour)) region.colour = draft.colour;
    region.cycleDefaults = !!draft?.cycleDefaults;
    restoreProtocols(region, draft?.protocols, legacyVariants);
    loaded.push(region);
  }
  restoreProtocolSharing(loaded, shared);
  experimentSettings.name = experiment ? data.name : "Alignment experiment";
  experimentSettings.directory = experiment
    ? (data.output?.directory ?? "")
    : "";
  for (const slide of app.slides.values())
    applyLabels(slide, labels.get(slide.id));
  resetPreview();
  updateActivity();
  resetSetup();
  app.library = library;
  rememberLibrary();
  regions = loaded;
  queueKey = "";
  current = regions[0];
  chooseMoving(current.moving);
  if (data.viewers) restoreViewers(data.viewers);
  app.dirty = false;
  updateSlides();
  showStep(jobs.length ? "queue" : "slides", true);
  status("Experiment restored.");
}
function savedViewers(sources) {
  return Object.fromEntries(
    Object.entries(panes).map(([side, pane]) => [
      side,
      {
        retain: pane.el.querySelector(".retain").checked,
        pointsLocked: pane.pointsLocked,
        slides: [...pane.displays]
          .filter(([id]) => sources.has(id))
          .map(([id, s]) => ({
            slide: record(app.slides.get(id)),
            dtype: s.dtype,
            selected: s.selected,
            mode: s.mode,
            linked: s.linked,
            full: s.full,
            mirrored: !!s.mirrored,
            rotation: s.rotation ?? 0,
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
    pane.pointsLocked = saved?.pointsLocked === true;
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
        mirrored: settings.mirrored === true,
        rotation: Number.isFinite(settings.rotation)
          ? settings.rotation % 360
          : 0,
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
    showStep(app.library.size ? "jobs" : "slides", true);
  $("panes").append(el);
  const viewer = OpenSeadragon({
    element: find(".viewer"),
    showNavigationControl: false,
    drawer: "canvas",
    overlayPreserveContentDirection: false,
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
    name: find(".assigned-slide"),
    channel: find(".channel"),
    channelSpec: "0",
    displays: new Map(),
    generation: 0,
    loaded: false,
  };
  initLandmarkTools(side, pane);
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
  find(".whole-image").onclick = () => {
    cancelDrawing(pane);
    applyBox(side, fullBox(editorSlide(side)));
  };
  find(".fit-box").onclick = () => fitBox(side);
  surface.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const box = surface.getBoundingClientRect();
    const start = slidePixel(
      side,
      reflectPixel(
        viewer.viewport,
        new OpenSeadragon.Point(
          event.clientX - box.left,
          event.clientY - box.top,
        ),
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
      reflectPixel(
        viewer.viewport,
        new OpenSeadragon.Point(
          event.clientX - bounds.left,
          event.clientY - bounds.top,
        ),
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
  viewer.addHandler("open", () => {
    const state = pane.displays.get(pane.slideId);
    viewer.viewport.setRotation(state?.rotation ?? 0, true);
    viewer.viewport.setFlip(!!state?.mirrored);
    showMirrorState();
    pane.loaded = true;
    render();
  });
  function showMirrorState() {
    const mirrored = viewer.viewport.getFlip();
    const button = find('[data-zoom="mirror"]');
    button.setAttribute("aria-pressed", String(mirrored));
    button.querySelector("span").textContent = mirrored ? "Mirrored" : "Mirror";
    button.title = mirrored
      ? "Mirrored view · restore original orientation"
      : "Mirror this view horizontally";
  }
  function storeOrientation() {
    const state = pane.displays.get(pane.slideId);
    if (!pane.loaded || !state) return;
    state.rotation = viewer.viewport.getRotation();
    state.mirrored = viewer.viewport.getFlip();
    app.dirty = true;
    showMirrorState();
  }
  viewer.addHandler("rotate", storeOrientation);
  viewer.addHandler("flip", storeOrientation);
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
    if (!event.quick || !pane.loaded || !usesEditorLandmarks()) return;
    event.preventDefaultAction = true;
    clickPane(side, event.position);
  });
  find(".viewer").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && pane.loaded && usesEditorLandmarks()) {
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
      const slide = editorSlide(side),
        vp = viewer.viewport;
      if (zoom === "expand") {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await el.requestFullscreen();
      } else if (zoom === "rotate")
        vp.setRotation((vp.getRotation() + 90) % 360);
      else if (zoom === "mirror") vp.setFlip(!vp.getFlip());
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
    slide = editorSlide(side),
    el = pane.el;
  cancelPointDrag(pane);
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
  pane.detail = editorLevel(side);
  el.querySelector(".welcome").hidden = !!slide;
  if (!slide) {
    el.querySelector(".welcome h4").textContent =
      "No assigned " + side + " image";
    el.querySelector(".welcome p").textContent = app.library.size
      ? "Assign the images for this pair in Jobs."
      : "Add images to the library to start a job.";
    el.querySelector(".open").textContent = app.library.size
      ? "Open Jobs"
      : "Open image import";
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
      ...(pane.detail != null ? { detail: pane.detail } : {}),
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
  else if (editorBox(side))
    pane.viewer.addOnceHandler(
      "open",
      () => generation === pane.generation && fitBox(side, true),
    );
  pane.viewer.addOnceHandler("open", () => {
    if (generation !== pane.generation) return;
    const request = pane.centreWhenOpen;
    pane.centreWhenOpen = null;
    if (
      request?.region !== current ||
      request.moving !== current.moving ||
      request.id !== current.selected
    )
      return;
    const row = observations(side).find((p) => p.id === request.id);
    if (row) pane.viewer.viewport.panTo(position(side, row.point), true);
  });
  pane.viewer.open(source);
}
function cancelDrawing(pane) {
  pane.start = null;
  pane.draftBox = null;
  pane.el.querySelector(".box-drawing").hidden = true;
}
function slidePixel(side, pixel, clamp = false) {
  const pane = panes[side],
    slide = editorSlide(side),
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
  const box = editorBox(side),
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
  const slide = editorSlide(side);
  const outside = observations(side).find((p) => !insideBox(p.point, box));
  const message = !validBox(box, slide)
    ? "Enter a positive box within the slide dimensions."
    : outside
      ? "This box excludes P" +
        outside.id +
        (usesEditorLandmarks()
          ? ". Move or remove that point first."
          : ". Include the saved landmark in the crop, or edit it in a pair that uses landmarks.")
      : "";
  if (message) {
    status(message);
    return message;
  }
  let adjusted = false;
  const previous = editorPrevious(side);
  if (previous) previous[1].box = box;
  else if (side === "reference") {
    current.referenceBox = box;
    if (current.outputLevels && !validOutputLevels(current)) {
      const choices = outputChoices(current);
      current.outputLevels = [
        ...new Set(
          current.outputLevels.map(
            (i) => choices.filter((c) => c.level <= i).at(-1).level,
          ),
        ),
      ];
      adjusted = true;
    }
  } else target().box = box;
  dirty();
  fitBox(side);
  status(
    "Crop set for " +
      slideLabel(slide) +
      (adjusted ? ". Output levels adjusted to the new crop size." : "."),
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
  $("boundsTitle").textContent = "Crop for " + slideLabel(editorSlide(side));
  $("boxError").textContent = "";
  fillBounds(editorBox(side));
  $("boundsDialog").showModal();
}
function position(side, point) {
  const slide = editorSlide(side),
    image = panes[side].viewer.world.getItemAt(0),
    size = image.getContentSize();
  return image.imageToViewportCoordinates(
    ((point[0] + 0.5) * size.x) / slide.width,
    ((point[1] + 0.5) * size.y) / slide.height,
  );
}
function observations(side) {
  if (side === "moving") return target()?.points ?? [];
  return editorPrevious(side)?.[1].points ?? current.landmarks;
}
function drawMarkers(side) {
  const pane = panes[side];
  pane.viewer.clearOverlays();
  syncLandmarks(side);
  if (!pane.loaded || !pane.viewer.world.getItemAt(0)) return;
  const box = pane.draftBox || editorBox(side);
  if (box) {
    const outline = document.createElement("div");
    outline.className = "box-outline " + side + (pane.draftBox ? " draft" : "");
    pane.viewer.addOverlay({ element: outline, location: boxRect(side, box) });
  }
}
function clickPane(side, pixel) {
  if (activeStep !== "editor" || !usesEditorLandmarks()) return;
  const pane = panes[side],
    slide = editorSlide(side),
    image = pane.viewer.world.getItemAt(0);
  if (!slide || !image || !target()) return;
  const viewport = pane.viewer.viewport;
  if (!editorBox("reference") || !editorBox("moving")) {
    status("Set a box on each slide before placing matching landmarks.");
    return;
  }
  for (const row of observations(side)) {
    if (
      viewport
        .pixelFromPoint(position(side, row.point), true)
        .distanceTo(pixel) < 11
    ) {
      selectLandmark(row.id);
      return;
    }
  }
  if (pane.pointsLocked) {
    status(
      "Unlock landmarks on the " +
        sideName(side) +
        " image to place or move a point.",
    );
    return;
  }
  const point = slidePixel(side, pixel);
  if (!point || !insideBox(point, editorBox(side))) {
    status("Place the landmark inside the " + side + " box.");
    return;
  }
  placeLandmark(side, point);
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
  assignJobColours();
  const t = target(),
    paired = linkPairCount(current, current.moving),
    needed = t ? minimumPairs(t) : minima[protocolDefaults.transform],
    landmarksEnabled = usesEditorLandmarks();
  for (const side of ["reference", "moving"]) {
    const pane = panes[side],
      box = editorBox(side),
      el = pane.el;
    for (const control of el.querySelectorAll(
      ".draw-box, .edit-box, .whole-image",
    ))
      control.disabled = !pane.loaded;
    el.querySelector(".draw-box").textContent = el.querySelector(".box-drawing")
      .hidden
      ? box
        ? "Redraw box"
        : "Draw box"
      : "Cancel drawing";
    el.querySelector(".fit-box").disabled = !box || !pane.loaded;
    const summary = el.querySelector(".box-summary");
    if (box) {
      const size = format(box[2]) + " × " + format(box[3]) + " px";
      const slide = editorSlide(side);
      summary.textContent =
        box[2] === slide.width && box[3] === slide.height
          ? "Whole image · " + size
          : size + " · at " + format(box[0]) + ", " + format(box[1]);
    } else summary.textContent = "No box selected";
  }
  if (!landmarksEnabled) {
    current.selected = null;
    current.pointAction = null;
  }
  $("automaticLandmarkNote").hidden = !t || landmarksEnabled;
  for (const id of [
    "landmarkTable",
    "landmarkActions",
    "landmarkReadiness",
    "landmarkCrosshair",
    "pairCount",
  ])
    $(id).hidden = !landmarksEnabled;
  const focusedPoint =
    document.activeElement?.closest("#rows button")?.dataset.pointId;
  $("rows").replaceChildren();
  const fixedPoints = new Map(
    observations("reference").map((p) => [p.id, p.point]),
  );
  const movingPoints = new Map(
    observations("moving").map((p) => [p.id, p.point]),
  );
  const pointIds = landmarksEnabled
    ? new Set([...fixedPoints.keys(), ...movingPoints.keys()])
    : new Set();
  for (const id of [...pointIds].sort((a, b) => a - b)) {
    const row = $("rows").insertRow(),
      select = document.createElement("button");
    select.textContent = "P" + id;
    select.dataset.pointId = id;
    select.setAttribute("aria-label", "Centre on landmark P" + id);
    select.setAttribute("aria-pressed", String(id === current.selected));
    row.onclick = () => selectLandmark(id, true);
    row.title = "Centre the views on P" + id;
    row.classList.toggle("selected", id === current.selected);
    row.insertCell().append(select);
    row.insertCell().textContent = fixedPoints.get(id)?.join(", ") ?? "—";
    row.insertCell().textContent = movingPoints.get(id)?.join(", ") ?? "—";
  }
  if (focusedPoint)
    $("rows")
      .querySelector('[data-point-id="' + focusedPoint + '"]')
      ?.focus({ preventScroll: true });
  $("emptyPoints").hidden = pointIds.size > 0;
  $("pairCount").textContent = paired + " paired";
  $("newPoint").disabled =
    !landmarksEnabled || editorSides.every((side) => panes[side].pointsLocked);
  $("deletePoint").disabled =
    !landmarksEnabled || current.selected === null || selectionLocked();
  $("removeMatch").disabled =
    !landmarksEnabled ||
    panes.moving.pointsLocked ||
    !movingPoints.has(current.selected);
  $("saveJob").disabled = !app.slides.size;
  $("mergeChannels").checked = current.mergeChannels;
  $("mergeChannels").disabled = !getSlide("reference");
  $("mergeNote").hidden = !current.mergeChannels;
  $("mergeNote").textContent =
    "Includes reference and moving channels, plus linked images marked for merging in Jobs.";
  $("loadJob").disabled = !app.token && !app.slides.size;
  $("transform").disabled = $("interpolation").disabled = !t;
  $("transform").value = t?.transform ?? protocolDefaults.transform;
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
  const issues = [],
    links = [];
  let count = 0,
    bytes = 0;
  const jobs = sectionJobs();
  const included = jobs.filter((r) => r.enabled);
  for (const r of included) {
    const entries = activeTargets(r);
    const issue = (msg, key, step) => {
      issues.push(msg);
      const b = document.createElement("button");
      markJob(b, r);
      b.textContent = r.name + " · " + msg;
      b.onclick = () => {
        if (!entries.length) return openSetup(r);
        goToAlignment(step || "editor", r, key || entries[0][0]);
      };
      links.push(b);
    };
    for (const item of sectionIssues(r))
      issue(
        (item.id ? slideLabel(app.slides.get(item.id)) + " · " : "") +
          item.message,
        item.id,
        item.step,
      );
    const problem = folderProblem(r, jobs);
    if (problem) {
      issues.push(problem);
      const b = node("button", r.name + " · " + problem);
      markJob(b, r);
      b.onclick = () => {
        current = r;
        updateSlides();
        $("sectionFolder").focus();
      };
      links.push(b);
    }
    count += entries.length;
    if (r.referenceBox && entries.length) {
      const sources = imageAssignments(r);
      const finest = r.outputLevels?.length
        ? outputChoices(r).find((c) => r.outputLevels.includes(c.level))?.size
        : r.referenceBox.slice(2);
      const pixels = finest ? finest[0] * finest[1] : 0;
      const mergedBytes = r.mergeChannels
        ? mergedSampleBytes(
            sources
              .filter((s) => s.includeInMerge)
              .map((s) => app.slides.get(s.id)),
          )
        : 0;
      for (const { id, includeInMerge } of sources) {
        const s = app.slides.get(id);
        bytes +=
          pixels *
          s.channels.length *
          (Number(s.dtype.match(/\d+$/)[0]) / 8 +
            (includeInMerge ? mergedBytes : 0));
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
    ? "Assign a reference and a moving image to a job in Jobs."
    : Object.values(panes).some(
          (p) => !p.el.querySelector(".box-drawing").hidden,
        )
      ? "Drag between opposite corners of the tissue region. Press Escape to cancel."
      : !editorBox("reference") || !t.box
        ? "Draw a box around the corresponding tissue on each slide."
        : !needed
          ? "Automatic registration · landmarks are disabled for this pair."
          : landmarkInstruction();
  if (activeStep === "editor")
    for (const side of editorSides) {
      renderPointTools(side);
      drawMarkers(side);
    }
  renderWorkflow();
}
let pollTimer;
function updateActivity() {
  const s = app.runState,
    running = s?.status === "running";
  const review = s?.jobs?.filter((j) => j.review?.length).length;
  const text =
    app.runMessage ||
    (running
      ? (s.name ? s.name + " · " : "") + s.label
      : s?.status === "complete"
        ? "Experiment complete" +
          (review ? " · " + review + " section(s) need review" : "")
        : s?.status === "partial"
          ? s.label
          : s?.status === "failed"
            ? "Run failed · " + s.error
            : "");
  $("runActivity").hidden = !text;
  const runningJob = running && s.jobs?.find((j) => j.status === "running");
  markJob($("globalRunLabel"), runningJob && reportJob(runningJob));
  $("globalRunLabel").textContent = text;
  $("runPercent").hidden = !running || !!app.runMessage;
  $("runPercent").textContent = running
    ? Math.round(s.progress * 100) + "%"
    : "";
  $("globalProgress").hidden = !running && !app.submitting;
  if (running && !app.runMessage) $("globalProgress").value = s.progress;
  else $("globalProgress").removeAttribute("value");
  $("previewActivity").hidden = !app.previewMessage;
  markJob($("globalPreviewLabel"), app.previewMessage && app.previewJob);
  $("globalPreviewLabel").textContent = app.previewMessage
    ? (app.previewJob?.name ? app.previewJob.name + " · " : "") +
      app.previewMessage
    : "";
  $("previewProgress").hidden = !app.preparing;
  $("viewReadyPreview").hidden = !app.previewAvailable;
  $("analysisActivity").hidden = !text && !app.previewMessage;
}
$("viewReadyPreview").onclick = openReadyPreview;
let pollId = 0;
async function poll() {
  clearTimeout(pollTimer);
  const id = ++pollId;
  const session = app.token;
  if (!session) return;
  let result;
  try {
    result = await request("/api/status");
  } catch {
    if (session === app.token && id === pollId) {
      $("jobStatus").textContent =
        "Reconnecting to the workstation for export status…";
      pollTimer = setTimeout(poll, 3000);
      app.runMessage = "Reconnecting to the workstation…";
      updateActivity();
    }
    return;
  }
  if (session !== app.token || id !== pollId) return;
  const changed = JSON.stringify(result) !== JSON.stringify(app.runState);
  if (!app.submitting) app.runMessage = "";
  app.runState = result;
  app.running = app.submitting || result.status === "running";
  updateActivity();
  pollTimer = setTimeout(poll, app.running ? 1400 : 5000);
  if (!changed) return;
  $("jobProgress").hidden = !app.running;
  if (result.status === "running") {
    $("jobProgress").value = result.progress;
    $("jobStatus").textContent =
      result.label + " · " + Math.round(result.progress * 100) + "%";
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
  if (
    !app.curationLabels &&
    sectionJobs()
      .filter((r) => r.enabled)
      .some((r) =>
        [r.reference, ...activeTargets(r).map(([id]) => id)].some((id) => {
          const slide = app.slides.get(id);
          return slide.displayName || slide.channelAliases;
        }),
      )
  ) {
    const message =
      "Save the experiment and reopen it in an updated workstation to export your image and channel names.";
    $("jobStatus").textContent = message;
    throw Error(message);
  }
  app.running = true;
  app.submitting = true;
  app.runMessage = "Checking queued sections…";
  updateActivity();
  render();
  try {
    await request("/api/run", experimentDocument());
    app.submitting = false;
    app.runMessage = "";
    await poll();
  } catch (error) {
    app.running = false;
    app.submitting = false;
    app.runMessage = "Could not start the queue · " + error.message;
    updateActivity();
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
$("wholeBox").onclick = () => fillBounds(fullBox(editorSlide(boundsSide)));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    for (const p of Object.values(panes)) {
      cancelDrawing(p);
      cancelPointDrag(p);
    }
    render();
  }
});
initWorkflow();
updateSlides();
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
  updateProtocol(current, target().protocolId, {
    transform: $("transform").value,
  });
  dirty();
};
$("interpolation").onchange = () => {
  updateProtocol(current, target().protocolId, {
    interpolation: $("interpolation").value,
  });
  dirty();
};
$("newPoint").onclick = () => {
  if (!usesEditorLandmarks()) return;
  current.selected = null;
  current.pointAction = "new";
  render();
};
$("removeMatch").onclick = () => removeObservation("moving");
$("deletePoint").onclick = () => {
  if (!usesEditorLandmarks() || current.selected === null || selectionLocked())
    return;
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
  current.pointAction = null;
  dirty();
};
$("preview").onclick = guard(showPreview);
$("run").onclick = guard(run);
$("previewScope").onchange = $("previewStage").onchange = renderPreviewPage;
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
