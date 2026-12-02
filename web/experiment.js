"use strict";

const experimentSchema = "pyramid-register/experiment/1";
const registrationMethods = {
  landmarks: {
    label: "Manual landmarks",
    stages: ["landmarkStage"],
    minimumPairs: (target) => minima[target.transform],
  },
  "valis-refine": {
    label: "Landmarks + VALIS refinement",
    stages: ["landmarkStage", "matchingStage"],
    matchingTitle: "VALIS refinement",
    matchingDescription:
      "VALIS matches features on the selected channels after the landmark warp and fits a similarity correction.",
    minimumPairs: (t) => minima[t.transform],
  },
  "valis-auto": {
    label: "VALIS automatic similarity",
    stages: ["matchingStage"],
    matchingTitle: "VALIS similarity fit",
    matchingDescription:
      "VALIS matches features in the two crops to estimate rotation, translation and uniform scale. Choose channels that show the same tissue structures.",
    minimumPairs: () => 0,
  },
  spatiomic: {
    label: "PathoPlex / spatiomic · phase correlation + SIFT",
    stages: ["matchingStage", "siftStage"],
    matchingTitle: "Phase correlation",
    matchingDescription:
      "Choose a shared structural channel in each crop. Phase correlation estimates the initial translation for SIFT refinement.",
    minimumPairs: () => 0,
  },
};
function matchChannel(slide, stored) {
  return (
    stored ??
    Math.max(
      0,
      slide.channels.findIndex((name) => /dapi/i.test(name)),
    )
  );
}
function newSectionId() {
  return (
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}
const jobPalette = [
  "#70c6eb",
  "#efa96f",
  "#a199ee",
  "#72cea0",
  "#ed93ac",
  "#e0cb71",
  "#70c9c8",
  "#b4c982",
];
function validJobColour(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}
function assignJobColours() {
  const used = new Set(
    regions
      .filter((r) => validJobColour(r.colour))
      .map((r) => r.colour.toLowerCase()),
  );
  let n = 0;
  for (const r of regions) {
    if (validJobColour(r.colour)) continue;
    let colour;
    do {
      const code = Math.imul(n, 140861);
      colour =
        jobPalette[n] ||
        "#" +
          [0, 7, 14]
            .map((shift) => (104 + ((code >>> shift) & 127)).toString(16))
            .join("");
      n++;
    } while (used.has(colour));
    used.add(colour);
    r.colour = colour;
  }
}
function tintJobOptions(select, jobs) {
  jobs.forEach((r, i) => {
    select.options[i].style.color = r.colour;
  });
}
function markJob(el, r) {
  const colour = r?.colour;
  el.classList.toggle("job-marked", validJobColour(colour));
  if (validJobColour(colour)) el.style.setProperty("--job-colour", colour);
  else el.style.removeProperty("--job-colour");
}
function reportJob(row, index) {
  if (validJobColour(row.colour)) return row;
  return (
    regions.find((r) => r.id === row.id) || {
      colour: jobPalette[(index ?? 0) % jobPalette.length],
    }
  );
}
function minimumPairs(target) {
  return registrationMethods[target.method ?? "landmarks"].minimumPairs(target);
}
function nativeCropSize(slide, box, level) {
  return slide.levels[level].map((n, i) =>
    Math.max(1, Math.round((box[i + 2] * n) / slide.levels[0][i])),
  );
}
function matchingSizeNotice(r, id) {
  const threshold = app.matchingWarningPixels;
  const t = r.targets.get(id);
  if (!(threshold > 0) || !t || t.method === "landmarks") return "";
  const previous = previousRound(r, id);
  const inputs = [
    previous
      ? ["Previous round’s moving", previous[0], previous[1].box, previous[1].movingLevel]
      : ["Fixed", r.reference, r.referenceBox, t.referenceLevel],
    ["Moving", id, t.box, t.movingLevel],
  ];
  const large = [];
  for (const [side, key, box, level] of inputs) {
    const slide = app.slides.get(key);
    if (level == null || !box || !slide?.levels?.[level]) continue;
    const size = nativeCropSize(slide, box, level);
    const pixels = size[0] * size[1];
    if (pixels > threshold) {
      const mp = format(pixels / 1_000_000);
      large.push(`${side} crop at L${level} is ${sizeLabel(size)} (${mp} MP).`);
    }
  }
  if (!large.length) return "";
  return large.join(" ") +
    " Matching at this resolution can take more memory and time. You can run with these settings.";
}
function outputChoices(r) {
  const slide = app.slides.get(r.reference),
    box = r.referenceBox;
  if (!slide?.levels?.length || !box) return [];
  let sizes;
  if (slide.levels.length > 1)
    sizes = slide.levels.map((_, i) => nativeCropSize(slide, box, i));
  else {
    sizes = [box.slice(2)];
    while (Math.max(...sizes.at(-1)) > 1)
      sizes.push(sizes.at(-1).map((n) => Math.ceil(n / 2)));
  }
  return sizes
    .map((size, level) => ({ size, level }))
    .filter(
      ({ size, level }) =>
        !level || size.some((v, i) => v !== sizes[level - 1][i]),
    );
}
function validOutputLevels(r, levels = r.outputLevels) {
  const choices = outputChoices(r);
  return (
    Array.isArray(levels) &&
    levels.length > 0 &&
    new Set(levels).size === levels.length &&
    levels.every((i) => choices.some((c) => c.level === i))
  );
}
function sizeLabel(size) {
  return size.map(format).join(" × ") + " px";
}
function outputSummary(r) {
  if (r.outputLevels == null) {
    const size = r.referenceBox.slice(2);
    return (
      (Math.max(...size) <= 256
        ? "Single-level OME-TIFF"
        : "Automatic pyramid") +
      " · " +
      sizeLabel(size)
    );
  }
  const grids = outputChoices(r).filter((c) =>
    r.outputLevels.includes(c.level),
  );
  return grids.length
    ? (grids.length === 1
        ? "Single-level OME-TIFF"
        : grids.length + " levels") +
        " · " +
        sizeLabel(grids[0].size)
    : "Choose output levels";
}
function renderLevels(t) {
  if (!t) return;
  const protocol = protocolFor(current, t);
  const previous = previousRound(current, current.moving);
  const sources = { reference: new Set(), moving: new Set() };
  for (const r of sectionJobs()) {
    activeTargets(r).forEach(([id, round], i) => {
      if (round.protocolId !== protocol.id) return;
      if (!i || r.sequenceMode !== "previous")
        sources.reference.add(app.slides.get(r.reference));
      sources.moving.add(app.slides.get(id));
    });
  }
  const fallback = [];
  for (const side of ["reference", "moving"]) {
    const slide = getSlide(side),
      select = $(side + "Level"),
      box = side === "reference" ? current.referenceBox : t.box,
      requested = protocol[side + "Level"];
    const options = [option("", "Auto · adaptive detail")];
    const available = new Set((slide.levels || []).keys());
    for (const s of sources[side]) {
      for (const i of (s.levels || []).keys()) available.add(i);
      if (requested != null && effectiveLevel(s, requested) == null)
        fallback.push(
          slideLabel(s) +
            " (" +
            (side === "reference" ? "fixed" : "moving") +
            " L" +
            requested +
            ")",
        );
    }
    if (requested != null) available.add(requested);
    for (const i of [...available].sort((a, b) => a - b)) {
      const size = slide.levels?.[i];
      options.push(
        option(
          String(i),
          levelLabel(i) +
            " · " +
            (size
              ? sizeLabel(box ? nativeCropSize(slide, box, i) : size) +
                (slide.levels.length === 1 ? " · single-level source" : "")
              : "Auto on this source"),
        ),
      );
    }
    selectOptions(select, options, requested?.toString());
    select.disabled = !available.size || !app.resolutionSelection;
  }
  $("levelNote").textContent = !app.resolutionSelection
    ? "Restart the workstation to enable resolution selection."
    : (previous
        ? "The fixed setting applies to section references. This pair uses the previous round’s moving level (" +
          levelLabel(previous[1].movingLevel) +
          ") for its fixed image."
        : app.token
          ? "Level dimensions are for this job. The selected levels also set the finest detail in the landmark editor."
          : "Portable viewers use the saved overviews.") +
      (t.method !== "landmarks"
        ? " Auto fits matching crops within 1,024 px. Export resolution is set in Output & run."
        : "");
  const matchingWarning = $("matchingLevelWarning");
  matchingWarning.textContent = matchingSizeNotice(current, current.moving);
  matchingWarning.hidden = !matchingWarning.textContent;
  const warning = $("levelFallback");
  warning.hidden = !fallback.length;
  const summary =
    "Auto is used for " +
    fallback.length +
    (fallback.length === 1 ? " input" : " inputs") +
    " with an unavailable protocol level.";
  warning.querySelector("summary").textContent = summary;
  const key = JSON.stringify(fallback);
  if (warning.dataset.key !== key) {
    warning.dataset.key = key;
    warning
      .querySelector("ul")
      .replaceChildren(...fallback.map((name) => node("li", name)));
  }
}
function renderOutputLevels() {
  const ref = getSlide("reference");
  const choices = outputChoices(current),
    custom = current.outputLevels != null;
  $("outputLevelMode").value = custom ? "custom" : "auto";
  $("outputLevelMode").disabled = !choices.length || !app.resolutionSelection;
  $("outputLevelChoices").hidden = !custom;
  $("outputLevelSummary").textContent = current.referenceBox
    ? outputSummary(current)
    : "Set a reference box to choose output levels.";
  if (!custom) return;
  const key = JSON.stringify([
    current.id,
    current.referenceBox,
    current.outputLevels,
  ]);
  if ($("outputLevels").dataset.key === key) return;
  $("outputLevels").dataset.key = key;
  const focused = document.activeElement?.dataset.outputLevel;
  $("outputLevels").replaceChildren(
    ...choices.map(({ size, level }) => {
      const label = node("label", undefined, "check-option"),
        input = document.createElement("input");
      input.type = "checkbox";
      input.dataset.outputLevel = String(level);
      input.checked = current.outputLevels.includes(level);
      input.disabled = input.checked && current.outputLevels.length === 1;
      const factor = current.referenceBox[2] / size[0];
      const spacing = ref.mpp?.[0]
        ? " · " + Number((factor * ref.mpp[0]).toPrecision(3)) + " µm/px in X"
        : "";
      label.append(
        input,
        document.createTextNode(
          (ref.levels.length > 1
            ? "L" + level
            : level
              ? "1/" + 2 ** level
              : "Full resolution") +
            " · " +
            sizeLabel(size) +
            spacing,
        ),
      );
      return label;
    }),
  );
  if (focused != null)
    $("outputLevels")
      .querySelector('[data-output-level="' + focused + '"]')
      ?.focus();
}

function renderOutputSharing(jobs) {
  const levels = current.outputLevels;
  const problems = [];
  if (levels != null) {
    for (const job of jobs) {
      if (validOutputLevels(job, levels)) continue;
      const choices = outputChoices(job);
      const missing = levels.filter((i) => !choices.some((c) => c.level === i));
      problems.push(
        job.name +
          " (" +
          (job.referenceBox
            ? missing.map(levelLabel).join(", ") + " unavailable"
            : "reference box needed") +
          ")",
      );
    }
  }
  const same =
    jobs.length > 1 &&
    jobs.every(
      (r) =>
        r.mergeChannels === current.mergeChannels &&
        JSON.stringify(r.outputLevels) === JSON.stringify(levels),
    );
  const button = $("applyOutputAll"),
    status = $("outputShareStatus");
  button.disabled =
    !jobs.includes(current) || jobs.length < 2 || !!problems.length || same;
  status.classList.toggle("level-warning", !!problems.length);
  status.textContent = problems.length
    ? "Choose levels available in every reference crop before copying. " +
      problems.join(", ") +
      "."
    : jobs.length < 2
      ? "Add a second job to copy these settings."
      : same
        ? "All " + jobs.length + " jobs use these output settings."
        : "Applies to all " + jobs.length + " jobs, including any on hold.";
}
const steps = [
  "slides",
  "jobs",
  "registration",
  "editor",
  "preview",
  "queue",
  "output",
];
let activeStep = "slides",
  workflowReady = false;
const experimentSettings = { name: "Alignment experiment", directory: "" };
const offlineThumbnails = new WeakMap();
let queueKey = "";

function hasSection(r) {
  return (
    r.configured ||
    r.referenceBox ||
    r.landmarks.length ||
    activeTargets(r).length
  );
}
function sectionJobs() {
  return regions.filter(hasSection);
}
function sectionIssues(r) {
  const issues = [],
    entries = activeTargets(r);
  if (!r.referenceBox)
    issues.push({
      message: "Draw the reference box",
      step: "editor",
      id: entries[0]?.[0],
    });
  if (r.outputLevels != null && !validOutputLevels(r))
    issues.push({
      message: "Review the section output levels",
      step: "output",
    });
  if (!entries.length)
    issues.unshift({ message: "Choose a moving slide", step: "jobs" });
  if (
    app.token &&
    !app.linkedImages &&
    (r.referenceLinkedImages.length ||
      entries.some(([, t]) => t.linkedImages.length))
  )
    issues.push({
      message: "Relaunch the workstation to export linked images",
    });
  if (
    app.token &&
    !app.cyclicRegistration &&
    (r.sequenceMode === "previous" ||
      entries.some(([, t]) => t.method === "spatiomic"))
  )
    issues.push({
      message: "Start the updated workstation for cyclic registration",
    });
  if (
    app.token &&
    !app.roundLandmarks &&
    unanchoredLandmarkIds(r, entries).length
  )
    issues.push({
      message:
        "Relaunch the workstation to export landmarks first placed on a moving round",
    });
  for (const [id, t] of entries) {
    if (t.method?.startsWith("valis-") && app.token && !app.valisWorker)
      issues.push({
        id,
        step: "registration",
        message: "Set up the optional VALIS workstation worker",
      });
    if (!t.box) issues.push({ id, message: "Draw the moving box" });
    else {
      const problem = landmarkProblem(r, id);
      if (problem) issues.push({ id, message: problem });
    }
  }
  return issues;
}
function folderProblem(r, jobs) {
  const name = outputSubfolder(r, jobs);
  if (
    name.length > 100 ||
    /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
    /[ .]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name) ||
    /^(run|experiment)\.(json|tmp)$/i.test(name)
  )
    return "Choose a valid section subfolder name";
  if (
    jobs.some(
      (other) =>
        other !== r &&
        other.enabled &&
        outputSubfolder(other, jobs).toLowerCase() === name.toLowerCase(),
    )
  )
    return "Section output subfolders must be unique";
  return "";
}
function outputSubfolder(r, jobs) {
  return (
    r.subfolder.trim() ||
    "region-" + String(jobs.indexOf(r) + 1).padStart(2, "0")
  );
}
function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function action(label, fn, description) {
  const b = node("button", label);
  b.type = "button";
  b.onclick = fn;
  if (description) b.setAttribute("aria-label", description);
  return b;
}
function editPair(region, id) {
  current = region;
  if (id) chooseMoving(id);
  updateSlides();
  showStep("editor");
}
function showStep(step, focus = false) {
  if (!steps.includes(step)) return;
  if (activeStep === "editor" && step !== "editor") {
    for (const p of Object.values(panes)) {
      // A hidden tab measures zero pixels. Keep the last visible viewport size.
      p.viewer.autoResize = false;
      if (!p.loaded) {
        p.needsOpen = true;
        p.generation++;
        p.viewer.close();
      }
      cancelDrawing(p);
      cancelPointDrag(p);
    }
  }
  if (
    ["registration", "editor", "preview", "queue", "output"].includes(step) &&
    !hasSection(current)
  ) {
    const first = sectionJobs()[0];
    if (first) {
      current = first;
      updateSlides();
    }
  }
  const changed = activeStep !== step;
  if (changed && activeStep === "jobs") {
    for (const menu of document.querySelectorAll(".job-menu[open]"))
      menu.open = false;
  }
  activeStep = step;
  $("stepPicker").value = step;
  for (const key of steps) {
    const tab = $("tab-" + key),
      active = key === step;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    $("step-" + key).hidden = !active;
  }
  const desktopTab = $("tab-" + step);
  if (focus)
    (desktopTab.getClientRects().length ? desktopTab : $("stepPicker")).focus({
      preventScroll: true,
    });
  if (step === "editor") {
    for (const p of Object.values(panes)) {
      p.viewer.autoResize = true;
    }
    updateSlides(true);
  } else render();
  if (changed) document.querySelector("main.workflow").scrollTop = 0;
}
function thumbChannel(slide, side) {
  const state = panes[side]?.displays.get(slide.id);
  return slide.rgb ? 0 : (state?.selected ?? 0);
}
function thumbnail(slide, box, side, whole = false) {
  const wrap = node("div", undefined, "thumb");
  if (!whole && !box) {
    wrap.append(node("span", "Box pending"));
    return wrap;
  }
  const img = new Image(),
    c = thumbChannel(slide, side);
  img.alt =
    (whole ? "Slide overview" : "Selected crop") + " of " + slideLabel(slide);
  img.title = slide.rgb ? "RGB" : channelLabel(slide, c);
  img.loading = "lazy";
  img.draggable = false;
  img.decoding = "async";
  img.onerror = () => wrap.replaceChildren(node("span", "Preview unavailable"));
  wrap.append(img);
  if (app.token) {
    const q = new URLSearchParams({
      id: slide.id,
      c: String(c),
      signature: slide.signature,
    });
    if (box) q.set("box", box.join(","));
    img.src = "/api/thumbnail?" + q;
  } else if (!box) {
    img.src = slide.previews[slide.rgb ? 0 : c];
  } else {
    let cache = offlineThumbnails.get(slide);
    if (!cache) {
      cache = new Map();
      offlineThumbnails.set(slide, cache);
    }
    const key = c + ";" + box.join(",");
    if (!cache.has(key)) {
      const original = new Image();
      original.src = slide.previews[slide.rgb ? 0 : c];
      cache.set(
        key,
        original.decode().then(() => {
          const [x, y, w, h] = box,
            scale = Math.min(192 / Math.max(w, h), 1);
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          const sx = original.width / slide.width,
            sy = original.height / slide.height;
          canvas
            .getContext("2d")
            .drawImage(
              original,
              x * sx,
              y * sy,
              w * sx,
              h * sy,
              0,
              0,
              canvas.width,
              canvas.height,
            );
          return canvas.toDataURL("image/jpeg");
        }),
      );
      if (cache.size > 64) cache.delete(cache.keys().next().value);
    }
    cache
      .get(key)
      .then((url) => (img.src = url))
      .catch(() => img.onerror());
  }
  return wrap;
}
function slideLabel(slide) {
  if (slide.displayName) return slide.displayName;
  if (
    !slide.cycleSources &&
    [...app.slides.values()].some(
      (s) => s.id !== slide.id && s.title === slide.title,
    )
  ) {
    const parent = (app.locations?.[slide.id] || slide.path)
      .replaceAll("\\", "/")
      .split("/")
      .slice(-3, -1)
      .join("/");
    if (parent) return parent + " / " + slide.title;
  }
  return slide.title;
}
function cropRow(region, id, t) {
  const moving = !!t,
    slide = app.slides.get(id),
    box = moving ? t.box : region.referenceBox,
    side = moving ? "moving" : "reference";
  const row = node("div", undefined, "crop-row"),
    desc = node("div", undefined, "crop-text");
  desc.append(
    node("small", moving ? "Moving slide" : "Reference section"),
    node("strong", slideLabel(slide)),
    node(
      "small",
      box
        ? format(box[2]) +
            " × " +
            format(box[3]) +
            " px · origin " +
            box.slice(0, 2).join(", ")
        : "Crop pending",
    ),
  );
  if (moving)
    desc.append(
      node(
        "small",
        t.method === "valis-auto" || t.method === "spatiomic"
          ? registrationMethods[t.method].label
          : (t.method === "valis-refine" ? "VALIS refinement · " : "") +
              transformLabel(t.transform) +
              " · " +
              linkPairCount(region, id) +
              " / " +
              minimumPairs(t) +
              " pairs",
      ),
    );
  row.append(thumbnail(slide, box, side), desc);
  for (const link of linksFor(region, id)) {
    desc.append(
      node(
        "small",
        "Linked · " +
          slideLabel(app.slides.get(link.id)) +
          (region.mergeChannels && link.includeInMerge
            ? " · separate + merged"
            : " · separate file"),
      ),
    );
  }
  if (moving)
    desc.append(
      node(
        "small",
        "Matches " +
          slideLabel(
            app.slides.get(previousRound(region, id)?.[0] ?? region.reference),
          ),
      ),
    );
  if (moving)
    row.append(
      action(
        "Edit pair",
        () => editPair(region, id),
        "Edit " + region.name + " with " + slideLabel(slide),
      ),
    );
  return row;
}
function transformLabel(value) {
  return (
    [...$("transform").options].find((o) => o.value === value)?.textContent ||
    value
  );
}
function removeSection(r) {
  if (
    !window.confirm(
      "Remove " +
        r.name +
        " and its image assignments, boxes and landmarks from this experiment? Its source images stay in the library.",
    )
  )
    return;
  const i = regions.indexOf(r);
  regions.splice(i, 1);
  if (!regions.length) regions.push(newRegion("Job 1"));
  if (current === r) {
    current = regions[Math.min(i, regions.length - 1)];
    chooseMoving(current.moving);
  }
  $("builderStatus").textContent = r.name + " removed.";
  app.dirty = true;
  updateSlides();
}
function renderQueue(jobs) {
  const key = JSON.stringify(
    jobs.map((r) => [
      r.id,
      r.name,
      r.colour,
      r.reference,
      r.enabled,
      r.referenceBox,
      r.subfolder,
      r.sequenceMode,
      r.outputLevels,
      r.mergeChannels,
      r.referenceLinkedImages,
      thumbChannel(app.slides.get(r.reference), "reference"),
      activeTargets(r).map(([id, t]) => [
        id,
        t.box,
        linkPairCount(r, id),
        landmarkProblem(r, id),
        t.transform,
        t.method,
        planReviewed(r, id),
        t.linkedImages,
        thumbChannel(app.slides.get(id), "moving"),
      ]),
    ]),
  );
  if (queueKey === key) return;
  queueKey = key;
  const oldFocus = document.activeElement?.dataset.queueFocus;
  const cards = jobs.map((r, i) => {
    const card = node("article", undefined, "queue-job"),
      head = node("div", undefined, "job-heading"),
      title = node("div");
    const entries = activeTargets(r),
      issues = sectionIssues(r),
      folder = folderProblem(r, jobs);
    card.dataset.jobId = r.id;
    card.style.setProperty("--job-colour", r.colour);
    const reviewPending = entries.some(([id]) => !planReviewed(r, id));
    markJob(head, r);
    title.append(
      node("h3", i + 1 + ". " + r.name),
      node(
        "span",
        !r.enabled
          ? "On hold"
          : issues.length
            ? issues[0].message
            : folder ||
              (reviewPending ? "Plan review recommended" : "Ready to submit"),
        "job-state " +
          (r.enabled
            ? issues.length || folder || reviewPending
              ? "pending"
              : "ready"
            : ""),
      ),
    );
    const actions = node("div", undefined, "actions"),
      include = node("label"),
      toggle = node("input");
    toggle.type = "checkbox";
    toggle.checked = r.enabled;
    toggle.dataset.queueFocus = r.id + "/include";
    toggle.setAttribute("aria-label", "Include " + r.name);
    toggle.onchange = () => {
      r.enabled = toggle.checked;
      dirty();
    };
    include.append(toggle, document.createTextNode("Include"));
    actions.append(include);
    function add(label, handler, disabled = false) {
      const b = action(label, handler, label + " · " + r.name);
      b.disabled = disabled;
      b.dataset.queueFocus = r.id + "/" + label;
      actions.append(b);
    }
    function move(by) {
      const from = regions.indexOf(r);
      regions.splice(from, 1);
      regions.splice(from + by, 0, r);
      dirty();
    }
    add("Up", () => move(-1), i === 0);
    add("Down", () => move(1), i === jobs.length - 1);
    add("Edit job", () => openSetup(r));
    add("Copy", () => {
      const duplicate = parseRegion(
        {
          ...structuredClone(job(r)),
          id: newSectionId(),
          colour: null,
          name: r.name + " (copy)",
          subfolder: "",
          enabled: false,
        },
        i + 1,
      );
      regions.splice(regions.indexOf(r) + 1, 0, duplicate);
      restoreProtocolSharing([r, duplicate], true);
      for (const t of duplicate.targets.values()) delete t.reviewedPlan;
      dirty();
    });
    add("Remove", () => removeSection(r));
    head.append(title, actions);
    card.append(head);
    const body = node("div", undefined, "job-body"),
      ref = node("div", undefined, "reference-crop"),
      moving = node("div", undefined, "moving-crops");
    ref.append(cropRow(r, r.reference, null));
    if (r.outputLevels != null)
      ref.append(node("small", outputSummary(r), "muted"));
    if (entries.length)
      for (const [id, t] of entries) moving.append(cropRow(r, id, t));
    else moving.append(action("Choose moving slides", () => openSetup(r)));
    body.append(ref, moving);
    card.append(body);
    return card;
  });
  $("queueList").replaceChildren(
    ...(cards.length
      ? cards
      : [
          node(
            "p",
            "Create a section job to choose its reference and moving slides.",
            "queue-empty",
          ),
        ]),
  );
  if (oldFocus) {
    const match = [
      ...$("queueList").querySelectorAll("[data-queue-focus]"),
    ].find((n) => n.dataset.queueFocus === oldFocus);
    (match?.disabled
      ? match.closest(".actions").querySelector("input")
      : match || $("queueNew")
    ).focus({ preventScroll: true });
  }
}
function experimentDocument() {
  const draft = regions.find((r) => !hasSection(r));
  const sources = new Set([...app.library, ...imageJobs().keys()]);
  return {
    schema: experimentSchema,
    sharedProtocols: true,
    name: experimentSettings.name.trim(),
    output: { directory: experimentSettings.directory.trim() },
    jobs: sectionJobs().map((r) => job(r)),
    ...(draft && {
      setupDraft: {
        name: draft.name,
        colour: draft.colour,
        cycleDefaults: !!draft.cycleDefaults,
        protocols: draft.protocols,
      },
    }),
    library: [...app.library],
    sources: [...sources]
      .map((id) => app.slides.get(id))
      .map((s) => ({
        slide: record(s),
        location: app.locations?.[s.id] || undefined,
      })),
    viewers: savedViewers(sources),
  };
}
function queueSummary(jobs) {
  const included = jobs.filter((r) => r.enabled),
    targets = included.reduce((n, r) => n + activeTargets(r).length, 0);
  return (
    included.length +
    " of " +
    jobs.length +
    " sections included · " +
    targets +
    " moving " +
    (targets === 1 ? "alignment" : "alignments")
  );
}
function previousRound(r, id) {
  if (r.sequenceMode !== "previous") return null;
  const entries = activeTargets(r),
    index = entries.findIndex(([key]) => key === id);
  return index > 0 ? entries[index - 1] : null;
}
function linkPairCount(r, id) {
  const t = r.targets.get(id),
    previous = previousRound(r, id);
  if (!t) return 0;
  const fixed = new Set(
    (previous ? previous[1].points : r.landmarks).map((p) => p.id),
  );
  return t.points.filter((p) => fixed.has(p.id)).length;
}
function cycleChannel(s) {
  const index = s.channels.findIndex((n) => /^NHS[ -]?405$/i.test(n));
  return s.rgb ? 0 : index >= 0 ? index : matchChannel(s);
}
function configureCycleTarget(ref, slide, target) {
  Object.assign(target, {
    assigned: true,
    box: fullBox(slide),
    referenceChannel: ref.cycleSources ? 0 : cycleChannel(ref),
    movingChannel: slide.cycleSources ? 0 : cycleChannel(slide),
  });
}
function renderWorkflow() {
  if (!workflowReady) return;
  const name = experimentSettings.name.trim();
  $("workspaceName").textContent =
    name && name !== "Alignment experiment"
      ? name
      : app.workspaceName || "Slide workspace";
  $("workspaceName").title = $("workspaceName").textContent;
  const jobs = sectionJobs(),
    entries = activeTargets();
  const t = target(),
    method = t?.method || "landmarks";
  const plan = registrationMethods[method];
  const usesLandmarks = plan.stages.includes("landmarkStage");
  $("queueNew").disabled = app.library.size < 2;
  $("registrationMethod").querySelector('option[value="spatiomic"]').disabled =
    !!app.token && !app.cyclicRegistration;
  if (activeStep === "slides" || activeStep === "jobs") {
    renderSetup();
    $("sequenceMode").value = current.sequenceMode;
    $("sequenceMode").disabled =
      !hasSection(current) || (!!app.token && !app.cyclicRegistration);
  }
  if (["registration", "editor", "preview"].includes(activeStep)) {
    renderStagePlan(activeStep, jobs, entries);
  }
  if (activeStep === "preview") renderPreviewPage();
  renderJobNavigator(
    activeStep,
    ["slides", "jobs"].includes(activeStep) ? regions : jobs,
  );
  renderWorkflowGuide(activeStep, jobs, entries);
  if (activeStep === "editor")
    $("editorModel").textContent = t
      ? registrationMethods[method].label +
        (usesLandmarks ? " · " + transformLabel(t.transform) : "")
      : "Set up an image pair to preview its alignment.";
  if (activeStep === "queue") {
    $("queueSummary").textContent = queueSummary(jobs);
    renderQueue(jobs);
    for (const card of $("queueList").querySelectorAll("[data-job-id]")) {
      card.classList.toggle("current-job", card.dataset.jobId === current.id);
    }
  }
  if (activeStep === "registration") {
    const disabled = !t,
      previous = previousRound(current, current.moving);
    renderProtocolSettings(t, entries);
    renderLevels(t);
    $("transform").disabled =
      $("interpolation").disabled =
      $("registrationMethod").disabled =
        disabled;
    $("registrationMethod").value = method;
    $("noRegistrationPair").hidden = !disabled;
    $("registrationResolution").hidden = $("registrationResampling").hidden =
      disabled;
    for (const stage of document.querySelectorAll(".registration-stage")) {
      const index = plan.stages.indexOf(stage.id);
      stage.hidden = disabled || index < 0;
      if (!stage.hidden)
        stage.querySelector(".stage-number").textContent = index + 1 + ".";
    }
    $("pairChannels").hidden = $("matchingStage").hidden;
    if (t && usesLandmarks) {
      const needed = minimumPairs(t),
        paired = linkPairCount(current, current.moving);
      $("landmarkPairsNote").textContent =
        paired +
        " paired · minimum " +
        needed +
        (needed === 1 ? " pair" : " pairs") +
        (previous
          ? " shared with the previous round."
          : ". Place corresponding points in the landmark editor.");
    }
    if (!$("matchingStage").hidden) {
      $("matchingTitle").textContent = plan.matchingTitle;
      $("matchingDescription").textContent = plan.matchingDescription;
      $("inheritedChannel").hidden = !previous;
      $("valisUnavailable").hidden = !(
        method.startsWith("valis-") &&
        app.token &&
        !app.valisWorker
      );
      for (const side of ["reference", "moving"]) {
        const inherited = side === "reference" && previous;
        const slide = inherited ? app.slides.get(previous[0]) : getSlide(side),
          select = $(side + "MatchChannel");
        selectOptions(
          select,
          slide.rgb
            ? [option("0", "Brightfield luminance")]
            : slide.channels.map((_, i) =>
                option(String(i), channelLabel(slide, i)),
              ),
          String(
            slide.rgb
              ? 0
              : matchChannel(
                  slide,
                  inherited ? previous[1].movingChannel : t[side + "Channel"],
                ),
          ),
        );
        select.disabled =
          !!inherited || slide.rgb || slide.channels.length === 1;
      }
    }
  }
  if (activeStep === "output") {
    const linked = [
      ...current.referenceLinkedImages,
      ...entries.flatMap(([, t]) => t.linkedImages),
    ];
    const merged = current.mergeChannels
      ? linked.filter((l) => l.includeInMerge).length
      : 0;
    $("linkedOutputNote").hidden = !linked.length;
    $("linkedOutputNote").textContent = linked.length
      ? linked.length +
        (linked.length === 1 ? " linked image" : " linked images") +
        " saved separately" +
        (current.mergeChannels
          ? " · " + merged + " included in the merged OME-TIFF"
          : "") +
        "."
      : "";
    $("outputSummary").textContent = queueSummary(jobs);
    renderOutputLevels();
    renderOutputSharing(jobs);
    $("mergeChannels").disabled = $("sectionFolder").disabled =
      !jobs.includes(current);
    $("sectionFolder").value = current.subfolder;
    $("sectionFolder").placeholder =
      "region-" +
      String(Math.max(1, jobs.indexOf(current) + 1)).padStart(2, "0");
    $("experimentName").value = experimentSettings.name;
    $("outputDirectory").value = experimentSettings.directory;
    $("outputDirectory").placeholder =
      app.output || "Use the compute workstation default";
    $("browseOutput").disabled = !app.token;
    setOutputFolderButton("openOutputFolder", experimentSettings.directory.trim() || app.output);
    setOutputFolderButton("openRunFolder", app.runState?.folder);
    renderRunReport(app.runState);
  }
}
function setOutputFolderButton(id, directory = "") {
  const button = $(id);
  button.hidden = !app.canOpenOutputFolder || !directory;
  if (button.value !== directory) {
    button.value = directory;
    button.title = directory;
    $(button.getAttribute("aria-describedby")).textContent = "";
  }
}
function renderRunReport(result) {
  const show = Array.isArray(result?.jobs);
  $("runReport").hidden = !show;
  if (!show) return;
  $("runRows").replaceChildren(
    ...result.jobs.map((r, i) => {
      const row = node("div", undefined, "run-row");
      markJob(row, reportJob(r, i));
      row.append(
        node("strong", i + 1 + ". " + r.name),
        node(
          "span",
          [r.status, r.folder, r.error, ...(r.review || [])]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      return row;
    }),
  );
}
function initWorkflow() {
  $("registrationMethod").replaceChildren(
    ...Object.entries(registrationMethods).map(([id, method]) =>
      option(id, method.label),
    ),
  );
  const picker = $("stepPicker");
  picker.replaceChildren(
    ...steps.map((step) =>
      option(
        step,
        $("tab-" + step)
          .textContent.trim()
          .replace(/\s+/g, " "),
      ),
    ),
  );
  picker.value = activeStep;
  picker.onchange = () => showStep(picker.value);
  for (const [i, step] of steps.entries()) {
    const tab = $("tab-" + step);
    tab.onclick = () => showStep(step);
    tab.onkeydown = (e) => {
      const next = {
        ArrowRight: (i + 1) % steps.length,
        ArrowLeft: (i + steps.length - 1) % steps.length,
        Home: 0,
        End: steps.length - 1,
      }[e.key];
      if (next !== undefined) {
        e.preventDefault();
        showStep(steps[next], true);
      }
    };
  }
  for (const button of document.querySelectorAll("[data-step]"))
    button.onclick = () => showStep(button.dataset.step, true);
  $("libraryNew").onclick = $("queueNew").onclick = newSetupJob;
  $("activityDetails").onclick = () => {
    showStep("output", true);
    ($("runReport").hidden ? $("jobStatus") : $("runReport")).scrollIntoView({
      block: "center",
    });
  };
  initSetup();
  $("sequenceMode").onchange = (e) => {
    current.sequenceMode = e.target.value;
    dirty();
  };
  initProtocolSettings();
  $("registrationMethod").onchange = (e) => {
    updateProtocol(current, target().protocolId, { method: e.target.value });
    dirty();
  };
  for (const side of ["reference", "moving"])
    $(side + "MatchChannel").onchange = (e) => {
      target()[side + "Channel"] = Number(e.target.value);
      dirty();
    };
  $("sectionFolder").oninput = (e) => {
    current.subfolder = e.target.value;
    dirty();
  };
  for (const side of ["reference", "moving"]) {
    $(side + "Level").onchange = (e) => {
      updateProtocol(current, target().protocolId, {
        [side + "Level"]: e.target.value === "" ? null : Number(e.target.value),
      });
      dirty();
    };
  }
  $("outputLevelMode").onchange = (e) => {
    current.outputLevels = e.target.value === "custom" ? [0] : null;
    dirty();
  };
  $("applyOutputAll").onclick = () => {
    const jobs = sectionJobs();
    if (
      !jobs.includes(current) ||
      (current.outputLevels &&
        jobs.some((r) => !validOutputLevels(r, current.outputLevels)))
    )
      return;
    for (const r of jobs) {
      r.outputLevels = current.outputLevels?.slice() ?? null;
      r.mergeChannels = current.mergeChannels;
    }
    dirty();
  };
  $("outputLevels").onchange = (e) => {
    const level = Number(e.target.dataset.outputLevel);
    current.outputLevels = e.target.checked
      ? [...current.outputLevels, level].sort((a, b) => a - b)
      : current.outputLevels.filter((i) => i !== level);
    dirty();
  };
  $("experimentName").oninput = (e) => {
    experimentSettings.name = e.target.value;
    dirty();
  };
  $("outputDirectory").oninput = (e) => {
    experimentSettings.directory = e.target.value;
    dirty();
  };
  $("browseOutput").onclick = guard(async () => {
    const session = app.token;
    const start = experimentSettings.directory || app.output;
    const directory = app.folderBrowser
      ? await pickWorkstationFolder("output", start)
      : (await request("/api/output-folder", { directory: start })).directory;
    if (directory && session === app.token) {
      experimentSettings.directory = directory;
      dirty();
    }
  });
  $("openOutputFolder").onclick = $("openRunFolder").onclick = async (event) => {
    const button = event.currentTarget;
    const directory = button.value;
    const message = $(button.getAttribute("aria-describedby"));
    const session = app.token;
    button.disabled = true;
    message.textContent = "";
    try {
      await request("/api/open-output-folder", { directory });
    } catch (error) {
      if (session === app.token && directory === button.value) message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  workflowReady = true;
  $("openSubmitted").onclick = guard(async () =>
    loadJob(await request("/api/submitted-experiment")),
  );
}
