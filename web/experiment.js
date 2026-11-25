"use strict";

const experimentSchema = "pyramid-register/experiment/1";
const registrationMethods = {
  landmarks: {
    label: "Manual landmarks",
    minimumPairs: (target) => minima[target.transform],
  },
  "valis-refine": {
    label: "Landmarks + VALIS refinement",
    minimumPairs: (t) => minima[t.transform],
  },
  "valis-auto": { label: "VALIS automatic similarity", minimumPairs: () => 0 },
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
function minimumPairs(target) {
  return registrationMethods[target.method ?? "landmarks"].minimumPairs(target);
}
const steps = ["slides", "editor", "queue", "output"];
let activeStep = "slides",
  workflowReady = false,
  editingSection = null;
const experimentSettings = { name: "Alignment experiment", directory: "" };
const offlineThumbnails = new WeakMap();
let queueKey = "",
  libraryKey = "";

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
  if (!r.referenceBox) issues.push({ message: "Draw the reference box" });
  if (!entries.length) issues.push({ message: "Choose a moving slide" });
  for (const [id, t] of entries) {
    const missing = minimumPairs(t) - t.points.length;
    if (t.method?.startsWith("valis-") && app.token && !app.valisWorker)
      issues.push({
        id,
        message: "Set up the optional VALIS workstation worker",
      });
    if (!t.box) issues.push({ id, message: "Draw the moving box" });
    else if (missing > 0)
      issues.push({
        id,
        message:
          missing + " more landmark " + (missing === 1 ? "pair" : "pairs"),
      });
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
    }
  }
  activeStep = step;
  for (const key of steps) {
    const tab = $("tab-" + key),
      active = key === step;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    $("step-" + key).hidden = !active;
  }
  if (focus) $("tab-" + step).focus();
  if (step === "editor") {
    for (const [side, p] of Object.entries(panes)) {
      p.viewer.autoResize = true;
      if (p.needsOpen) {
        p.needsOpen = false;
        openPane(side);
      }
    }
  }
  if (step === "output") {
    const entries = activeTargets();
    if (entries.length && !entries.some(([id]) => id === current.moving)) {
      chooseMoving(entries[0][0]);
      updateSlides(true);
    }
  }
  render();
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
  img.alt = (whole ? "Slide overview" : "Selected crop") + " of " + slide.title;
  img.title = slide.rgb ? "RGB" : slide.channels[c];
  img.loading = "lazy";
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
function renderLibrary() {
  const key = JSON.stringify(
    [...app.slides.values()].map((s) => [s.id, s.signature]),
  );
  if (key === libraryKey) return;
  libraryKey = key;
  $("libraryCount").textContent = app.slides.size
    ? app.slides.size + " slides available for section jobs."
    : "Add scanner files or open a prepared overview workspace.";
  const cards = [...app.slides.values()].map((s) => {
    const card = node("article", undefined, "library-slide"),
      choose = action("Use as reference", () => sectionDialog(null, s.id));
    choose.disabled = app.slides.size < 2;
    card.append(
      thumbnail(s, null, null, true),
      node("strong", s.title),
      node(
        "small",
        format(s.width) +
          " × " +
          format(s.height) +
          " px · " +
          s.channels.length +
          " channels · " +
          s.dtype,
        "muted",
      ),
      choose,
    );
    return card;
  });
  $("libraryList").replaceChildren(...cards);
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
    node("strong", slide.title),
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
        t.method === "valis-auto"
          ? registrationMethods[t.method].label
          : (t.method === "valis-refine" ? "VALIS refinement · " : "") +
              transformLabel(t.transform) +
              " · " +
              t.points.length +
              " / " +
              minimumPairs(t) +
              " pairs",
      ),
    );
  row.append(thumbnail(slide, box, side), desc);
  if (moving)
    row.append(
      action(
        "Edit pair",
        () => editPair(region, id),
        "Edit " + region.name + " with " + slide.title,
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
      "Remove " + r.name + " and its boxes and landmarks from this experiment?",
    )
  )
    return;
  const i = regions.indexOf(r);
  regions.splice(i, 1);
  if (!regions.length)
    regions.push(newRegion("Region 1", r.reference, r.moving));
  if (current === r) {
    current = regions[Math.min(i, regions.length - 1)];
    chooseMoving(current.moving);
  }
  app.dirty = true;
  updateSlides();
}
function renderQueue(jobs) {
  const key = JSON.stringify(
    jobs.map((r) => [
      r.id,
      r.name,
      r.reference,
      r.enabled,
      r.referenceBox,
      r.subfolder,
      thumbChannel(app.slides.get(r.reference), "reference"),
      activeTargets(r).map(([id, t]) => [
        id,
        t.box,
        t.points.length,
        t.transform,
        t.method,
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
    title.append(
      node("h3", i + 1 + ". " + r.name),
      node(
        "span",
        !r.enabled
          ? "On hold"
          : issues.length
            ? issues[0].message
            : folder || "Ready to submit",
        "job-state " +
          (r.enabled ? (issues.length || folder ? "pending" : "ready") : ""),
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
    add("Set up", () => sectionDialog(r));
    add("Copy", () => {
      const duplicate = parseRegion(
        {
          ...structuredClone(job(r)),
          id: newSectionId(),
          name: r.name + " (copy)",
          subfolder: "",
          enabled: false,
        },
        i + 1,
      );
      regions.splice(regions.indexOf(r) + 1, 0, duplicate);
      dirty();
    });
    add("Remove", () => removeSection(r));
    head.append(title, actions);
    card.append(head);
    const body = node("div", undefined, "job-body"),
      ref = node("div", undefined, "reference-crop"),
      moving = node("div", undefined, "moving-crops");
    ref.append(cropRow(r, r.reference, null));
    if (entries.length)
      for (const [id, t] of entries) moving.append(cropRow(r, id, t));
    else moving.append(action("Choose moving slides", () => sectionDialog(r)));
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
function sectionDialog(region = null, reference = null) {
  if (app.slides.size < 2) return;
  editingSection = region;
  $("sectionError").textContent = "";
  $("sectionTitle").textContent = region
    ? "Edit section job"
    : "New section job";
  let number = sectionJobs().length + 1;
  while (regions.some((r) => hasSection(r) && r.name === "Section " + number))
    number++;
  $("sectionName").value = region?.name || "Section " + number;
  const selectedRef =
    region?.reference ||
    reference ||
    current.reference ||
    app.slides.keys().next().value;
  selectOptions(
    $("sectionReference"),
    [...app.slides.values()].map((s) => option(s.id, s.title)),
    selectedRef,
  );
  $("sectionReference").disabled = !!region;
  const checked = region
    ? activeTargets(region).map(([id]) => id)
    : [current.moving];
  function choices() {
    const available = [...app.slides.values()].filter(
      (s) => s.id !== $("sectionReference").value,
    );
    $("sectionTargets").replaceChildren(
      ...available.map((s) => {
        const label = node("label", undefined, "target-option"),
          check = node("input");
        check.type = "checkbox";
        check.value = s.id;
        check.checked = checked.includes(s.id);
        label.append(check, document.createTextNode(s.title));
        return label;
      }),
    );
  }
  $("sectionReference").onchange = choices;
  choices();
  $("sectionDialog").showModal();
  $("sectionName").select();
}
function commitSection(event) {
  event.preventDefault();
  const name = $("sectionName").value.trim(),
    ref = $("sectionReference").value;
  const ids = [...$("sectionTargets").querySelectorAll(":checked")].map(
    (el) => el.value,
  );
  if (!name || !ids.length) {
    $("sectionError").textContent =
      "Enter a section name and choose at least one moving slide.";
    return;
  }
  const r = editingSection || newRegion(name, ref, ids[0]);
  if (
    editingSection &&
    activeTargets(r).some(
      ([id, t]) => !ids.includes(id) && (t.points.length || t.box),
    ) &&
    !window.confirm(
      "Remove the deselected moving crops and their landmark matches from this section?",
    )
  )
    return;
  const targets = new Map();
  for (const id of ids) {
    const t = r.targets.get(id) || blankTarget();
    t.assigned = true;
    targets.set(id, t);
  }
  r.targets = targets;
  r.configured = true;
  r.name = name;
  if (!editingSection) {
    if (sectionJobs().length) regions.push(r);
    else regions = [r];
  }
  current = r;
  chooseMoving(ids.includes(r.moving) ? r.moving : ids[0]);
  app.dirty = true;
  $("sectionDialog").close();
  updateSlides();
  showStep("editor", true);
}

function experimentDocument() {
  return {
    schema: experimentSchema,
    name: experimentSettings.name.trim(),
    output: { directory: experimentSettings.directory.trim() },
    jobs: sectionJobs().map((r) => job(r)),
    sources: [...app.slides.values()].map((s) => ({
      slide: record(s),
      location: app.locations?.[s.id] || undefined,
    })),
    viewers: savedViewers(),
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
function renderWorkflow() {
  if (!workflowReady) return;
  const name = experimentSettings.name.trim();
  $("workspaceName").textContent =
    name && name !== "Alignment experiment"
      ? name
      : app.workspaceName || "Slide workspace";
  const jobs = sectionJobs(),
    unavailable = app.slides.size < 2;
  for (const id of ["libraryNew", "queueNew", "manageMoving"])
    $(id).disabled = unavailable;
  const t = target(),
    method = t?.method || "landmarks",
    automatic = method === "valis-auto";
  $("editorMethod").value = method;
  $("editorMethod").disabled = !t;
  $("editorTransform").value = automatic
    ? "similarity"
    : t?.transform || "bspline";
  $("editorTransform").disabled = !t || automatic;
  $("editorTransform").hidden = document.querySelector(
    "label[for=editorTransform]",
  ).hidden = automatic;
  if (activeStep === "slides") renderLibrary();
  if (activeStep === "queue") {
    $("queueSummary").textContent = queueSummary(jobs);
    renderQueue(jobs);
  }
  if (activeStep === "output") {
    $("outputSummary").textContent = queueSummary(jobs);
    selectOptions(
      $("settingsRegion"),
      jobs.map((r, i) => option(r.id, i + 1 + ". " + r.name)),
      current.id,
    );
    const entries = activeTargets();
    selectOptions(
      $("settingsMoving"),
      entries.map(([id]) => option(id, app.slides.get(id).title)),
      current.moving,
    );
    const disabled = !entries.some(([id]) => id === current.moving);
    $("transform").disabled =
      $("interpolation").disabled =
      $("registrationMethod").disabled =
        disabled;
    $("registrationMethod").value = method;
    $("transform").disabled = disabled || automatic;
    $("transform").closest("label").hidden = automatic;
    if (automatic) $("transform").value = "similarity";
    $("matchChannels").hidden = disabled || method === "landmarks";
    if (!$("matchChannels").hidden) {
      for (const side of ["reference", "moving"]) {
        const slide = getSlide(side),
          select = $(side + "MatchChannel");
        selectOptions(
          select,
          slide.rgb
            ? [option("0", "Brightfield luminance")]
            : slide.channels.map((name, i) => option(String(i), name)),
          String(slide.rgb ? 0 : matchChannel(slide, t[side + "Channel"])),
        );
        select.disabled = slide.rgb || slide.channels.length === 1;
      }
    }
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
    renderRunReport(app.runState);
  }
}
function renderRunReport(result) {
  const show = Array.isArray(result?.jobs);
  $("runReport").hidden = !show;
  if (!show) return;
  $("runRows").replaceChildren(
    ...result.jobs.map((r, i) => {
      const row = node("div", undefined, "run-row");
      row.append(
        node("strong", i + 1 + ". " + r.name),
        node("span", [r.status, r.folder, r.error].filter(Boolean).join(" · ")),
      );
      return row;
    }),
  );
}
function initWorkflow() {
  for (const id of ["registrationMethod", "editorMethod"])
    $(id).replaceChildren(
      ...Object.entries(registrationMethods).map(([id, m]) =>
        option(id, m.label),
      ),
    );
  $("transform").replaceChildren(
    ...[...$("editorTransform").options].map((o) =>
      option(o.value, o.textContent),
    ),
  );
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
  $("libraryNew").onclick =
    $("queueNew").onclick =
    $("addRegion").onclick =
      () => sectionDialog();
  $("manageMoving").onclick = () => sectionDialog(current);
  $("cancelSection").onclick = () => $("sectionDialog").close();
  $("sectionForm").onsubmit = commitSection;
  $("settingsRegion").onchange = () => {
    current = regions.find((r) => r.id === $("settingsRegion").value);
    const entries = activeTargets();
    chooseMoving(entries[0]?.[0] || current.moving);
    updateSlides();
  };
  $("settingsMoving").onchange = () => {
    chooseMoving($("settingsMoving").value);
    updateSlides(true);
  };
  $("editorTransform").onchange = () => {
    target().transform = $("editorTransform").value;
    dirty();
  };
  $("registrationMethod").onchange = $("editorMethod").onchange = (e) => {
    target().method = e.target.value;
    target().assigned = true;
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
    const result = await request("/api/output-folder", {
      directory: experimentSettings.directory || app.output,
    });
    if (result.directory && session === app.token) {
      experimentSettings.directory = result.directory;
      dirty();
    }
  });
  workflowReady = true;
  $("openSubmitted").onclick = guard(async () =>
    loadJob(await request("/api/submitted-experiment")),
  );
}
