"use strict";

let libraryGrid;
let libraryKey = "",
  labelSource = null;

function channelLabel(slide, index) {
  return slide.channelAliases?.[index] || slide.channels[index];
}

function applyLabels(slide, labels) {
  const name = labels?.displayName;
  const channels = labels?.channelAliases;
  if (name) slide.displayName = name;
  else delete slide.displayName;
  if (channels?.some(Boolean)) slide.channelAliases = [...channels];
  else delete slide.channelAliases;
}

function savedLabels(sources, jobs) {
  const labels = new Map();
  const records = jobs.flatMap((j) => [
    j.reference,
    ...(j.referenceLinkedImages || []).map((l) => l.slide),
    ...j.targets.flatMap((t) => [
      t.slide,
      ...(t.linkedImages || []).map((l) => l.slide),
    ]),
  ]);
  for (const s of [
    ...records,
    ...(sources || []).map((entry) => entry.slide),
  ]) {
    const slide = resolveSavedSlide(s);
    if (!slide) continue;
    const valid = (v) =>
      v == null ||
      (typeof v === "string" &&
        v.length <= 120 &&
        !/[\u0000-\u001f\ud800-\udfff\ufffe\uffff]/u.test(v));
    if (
      !valid(s.displayName) ||
      (s.channelAliases != null &&
        (!Array.isArray(s.channelAliases) ||
          s.channelAliases.length !== slide.channels.length ||
          !s.channelAliases.every(valid)))
    )
      throw Error("Invalid image or channel name.");
    labels.set(slide.id, s);
  }
  return labels;
}

function resetSetup() {
  resetImageBrowser();
  libraryKey = planKey = "";
  $("jobOptions").open = false;
  libraryGrid?.deselectAll();
  $("librarySearch").value = "";
  libraryGrid?.setGridOption("quickFilterText", "");
  $("builderStatus").textContent = "";
}

function openSetup(region) {
  current = region;
  $("builderStatus").textContent = "";
  showStep("jobs", true);
  updateSlides(true);
}

function newSetupJob() {
  let draft = regions.find((r) => !hasSection(r));
  if (!draft) {
    let n = sectionJobs().length + 1;
    while (regions.some((r) => r.name === "Section " + n)) n++;
    draft = newRegion("Section " + n);
    draft.protocols = [current.protocols[0]];
    regions.push(draft);
  }
  openSetup(draft);
  $("jobOptions").open = true;
  $("builderName").focus();
  $("builderName").select();
}

function selectedImages() {
  const ids = [];
  libraryGrid.forEachNodeAfterFilterAndSort((n) => {
    if (n.isSelected()) ids.push(n.data.id);
  });
  return ids;
}

function referenceProblem(ids) {
  if (ids.length !== 1 || !app.library.has(ids[0]))
    return "Select one library image.";
  const entries = activeTargets();
  if (entries.some(([id]) => id === ids[0]))
    return "Remove this image from the moving list before using it as the reference.";
  if (
    imageAssignments(current).some(
      (a) => a.id === ids[0] && a.id !== current.reference,
    )
  )
    return "Unlink this image before assigning it as the reference.";
  if (
    (current.referenceBox &&
      JSON.stringify(current.referenceBox) !==
        JSON.stringify(initialBox(getSlide("reference")))) ||
    current.referenceLinkedImages.length ||
    current.landmarks.length ||
    current.outputLevels ||
    entries.some(([, t]) => t.points.length || t.referenceChannel != null)
  )
    return "Create a new job to use a different reference for these settings.";
  return "";
}

function setupChanged(message) {
  $("builderStatus").textContent = message;
  app.dirty = true;
  updateSlides(true);
}

function setReference(ids) {
  const problem = referenceProblem(ids);
  if (problem) {
    $("builderStatus").textContent = problem;
    return;
  }
  current.reference = ids[0];
  current.referenceBox = initialBox(getSlide("reference"));
  current.configured = true;
  current.targets.delete(current.reference);
  const entries = activeTargets();
  for (const [id, t] of entries) assignProtocol(current, id, t.protocolId);
  if (!entries.some(([id]) => id === current.moving))
    chooseMoving(entries[0]?.[0] || null);
  if (current.cycleDefaults) {
    current.referenceBox = fullBox(getSlide("reference"));
    current.mergeChannels = true;
  }
  setupChanged("Reference set.");
}

function addMoving(ids) {
  if (!current.reference || !hasSection(current)) {
    $("builderStatus").textContent = "Set the reference image first.";
    return;
  }
  const existing = new Set(imageAssignments(current).map((a) => a.id));
  const added = ids.filter(
    (id) =>
      id !== current.reference && !existing.has(id) && app.library.has(id),
  );
  if (!added.length) {
    $("builderStatus").textContent =
      "Those images are already assigned in this job.";
    return;
  }
  // A viewer may already have an unassigned target. Append new rounds in selection order.
  for (const id of added) {
    const t = current.targets.get(id) || blankTarget();
    current.targets.delete(id);
    current.targets.set(id, t);
    assignProtocol(current, id, current.protocols[0].id);
    t.assigned = true;
    t.box ??= initialBox(app.slides.get(id));
    if (current.cycleDefaults)
      configureCycleTarget(getSlide("reference"), app.slides.get(id), t);
  }
  current.configured = true;
  if (!existing.has(current.moving)) chooseMoving(added[0]);
  setupChanged(
    added.length === 1
      ? "Moving image added."
      : added.length + " moving images added.",
  );
}

function reorderMoving(ids) {
  const ordered = new Set(ids);
  current.targets = new Map([
    ...ids.map((id) => [id, current.targets.get(id)]),
    ...[...current.targets].filter(([id]) => !ordered.has(id)),
  ]);
  $("builderStatus").textContent = "Round order updated.";
  dirty();
}

function moveRound(id, delta) {
  const ids = activeTargets().map(([id]) => id);
  const index = ids.indexOf(id);
  if (index < 0 || index + delta < 0 || index + delta >= ids.length) return;
  ids.splice(index, 1);
  ids.splice(index + delta, 0, id);
  reorderMoving(ids);
}

function removeMovingImage(id) {
  const t = current.targets.get(id);
  if (
    !t ||
    ((t.box || t.points.length || t.linkedImages.length) &&
      !window.confirm(
        "Remove this moving image, its landmarks and its linked image assignments from this job?",
      ))
  )
    return;
  current.targets.delete(id);
  if (current.moving === id) chooseMoving(activeTargets()[0]?.[0] || null);
  setupChanged("Moving image removed.");
}

function addLinked(ownerId, ids) {
  const owner = app.slides.get(ownerId);
  if (!owner) return;
  const assigned = new Set(imageAssignments(current).map((a) => a.id));
  const added = ids.filter((id) => app.library.has(id) && !assigned.has(id));
  if (!added.length) {
    $("builderStatus").textContent =
      "Select an unassigned library image to link.";
    return;
  }
  const mismatch = added
    .map((id) => app.slides.get(id))
    .find((slide) => !compatibleLinkGrid(owner, slide));
  if (mismatch) {
    $("builderStatus").textContent =
      slideLabel(mismatch) +
      " must share the source image’s dimensions, origin and pixel size.";
    return;
  }
  linksFor(current, ownerId).push(
    ...added.map((id) => ({ id, includeInMerge: true })),
  );
  $("builderStatus").textContent =
    added.length + " linked to " + slideLabel(owner) + ".";
  dirty();
}

function editNames() {
  const ids = selectedImages();
  if (ids.length !== 1) return;
  labelSource = app.slides.get(ids[0]);
  $("labelSource").textContent =
    app.locations?.[labelSource.id] || labelSource.path;
  $("imageAlias").value = labelSource.displayName || "";
  $("imageAlias").placeholder = labelSource.title;
  $("channelAliases").replaceChildren(
    ...labelSource.channels.map((name, i) => {
      const field = node("label"),
        input = node("input");
      input.maxLength = 120;
      input.placeholder = name;
      input.value = labelSource.channelAliases?.[i] || "";
      field.append(node("span", i + 1 + " · " + name), input);
      return field;
    }),
  );
  $("labelsDialog").showModal();
  $("imageAlias").focus();
}

function slideCell(params) {
  const row = params.data,
    cell = node("div", undefined, "image-cell");
  const text = node("div", undefined, "image-description");
  const name = node("strong", row.name);
  name.title = row.name;
  const detail = node("small", row.detail);
  detail.title = row.detail;
  text.append(name, detail);
  cell.append(thumbnail(row.slide, row.box, row.side, !row.box), text);
  return cell;
}

function cropDetail(slide, box) {
  if (!box) return "Crop pending";
  const whole = box[2] === slide.width && box[3] === slide.height;
  return (
    (whole ? "Whole image" : "Crop") +
    " · " +
    format(box[2]) +
    " × " +
    format(box[3]) +
    " px"
  );
}

function setupButtons() {
  if (!libraryGrid) return;
  const ids = selectedImages(),
    entries = activeTargets();
  const outside = outsideLibrary();
  $("editLabels").hidden = outside;
  $("editLabels").disabled = ids.length !== 1;
  $("curateLibrary").disabled = !ids.length;
  $("curateLibrary").textContent = outside
    ? "Restore to library"
    : "Remove from library";
  const selectedJobs = new Map();
  for (const id of ids) {
    for (const job of libraryGrid.getRowNode(id)?.data.jobs || [])
      selectedJobs.set(job.id, job.name);
  }
  const jobNames = [...selectedJobs.values()].join(", ");
  const use =
    selectedJobs.size === 1
      ? "Used in " + jobNames
      : selectedJobs.size + " jobs";
  $("librarySelection").textContent = ids.length
    ? ids.length + " selected · " + (selectedJobs.size ? use : "Unassigned")
    : "No images selected";
  $("librarySelection").title = jobNames;
  $("libraryHint").textContent =
    activeStep === "jobs"
      ? "Drag an image to a role in the plan, or select it and use the assignment buttons."
      : outside
        ? "Restore an image to make it available for jobs."
        : selectedJobs.size
          ? "Removing an image from the library preserves existing job assignments."
          : "";
  $("libraryHint").hidden = !$("libraryHint").textContent;
  const problem = referenceProblem(ids);
  $("useReference").disabled = Boolean(problem);
  $("useReference").title = problem;
  const assigned = new Set(imageAssignments(current).map((a) => a.id));
  const canAssign =
    !outside && hasSection(current) && ids.some((id) => !assigned.has(id));
  $("addMoving").disabled = !canAssign;
  for (const button of document.querySelectorAll(".assign-linked"))
    button.disabled = !canAssign;
  $("builderRegistration").disabled = !entries.length;
}

function initSetup() {
  initImageBrowser();
  const theme = agGrid.themeQuartz.withParams({
    browserColorScheme: "dark",
    backgroundColor: "#182225",
    foregroundColor: "#e5eeec",
    headerBackgroundColor: "#202e31",
    headerTextColor: "#b2c5c1",
    borderColor: "#354448",
    accentColor: "#92d9c1",
    selectedRowBackgroundColor: "#28443f",
    rowHoverColor: "#203234",
    fontFamily: 'Inter, "Segoe UI", sans-serif',
    fontSize: 13,
    spacing: 5,
    wrapperBorder: false,
    wrapperBorderRadius: 0,
  });
  const common = {
    theme,
    getRowId: (p) => p.data.id,
    rowHeight: 58,
    headerHeight: 32,
    animateRows: false,
    rowData: [],
    defaultColDef: { sortable: false, suppressMovable: true },
    onSelectionChanged: setupButtons,
  };
  libraryGrid = agGrid.createGrid($("libraryGrid"), {
    ...common,
    rowSelection: {
      mode: "multiRow",
      enableClickSelection: true,
      selectAll: "filtered",
    },
    selectionColumnDef: { width: 36, minWidth: 36 },
    suppressColumnMoveAnimation: true,
    onGridSizeChanged: (e) => {
      if (e.clientWidth) {
        e.api.setColumnsVisible(["directory"], e.clientWidth >= 520);
        e.api.setColumnsVisible(["channelCount"], e.clientWidth >= 420);
        e.api.setColumnsVisible(["type"], e.clientWidth >= 345);
      }
    },
    isExternalFilterPresent: () => true,
    doesExternalFilterPass: (n) => libraryMatches(n.data),
    rowDragMultiRow: true,
    rowDragEntireRow: false,
    columnDefs: [
      {
        field: "name",
        headerName: "Image",
        flex: 1,
        minWidth: 130,
        sortable: true,
        rowDrag: (p) => app.library.has(p.data.id),
        cellRenderer: slideCell,
        getQuickFilterText: (p) => p.data.search,
      },
      {
        field: "directory",
        headerName: "Folder",
        width: 110,
        sortable: true,
        tooltipField: "directory",
        valueFormatter: (p) => p.value?.split("/").at(-1) || "Workspace root",
      },
      { field: "type", headerName: "Type", width: 88, sortable: true },
      {
        field: "channelCount",
        headerName: "Ch.",
        headerTooltip: "Number of channels",
        width: 54,
        sortable: true,
      },
    ],
    localeText: {
      noRowsToShow: "Import images or open an overview workspace.",
      noMatchingRows: "No images match this search.",
    },
    onFilterChanged: () => {
      showLibraryCount();
      setupButtons();
    },
  });
  initJobBoard();
  $("libraryTrayToggle").onclick = () =>
    foldLibraryTray(
      $("libraryTrayToggle").getAttribute("aria-expanded") === "true",
    );
  $("librarySearch").oninput = (e) =>
    libraryGrid.setGridOption("quickFilterText", e.target.value);
  $("editLabels").onclick = editNames;
  $("cancelLabels").onclick = () => $("labelsDialog").close();
  $("labelsForm").onsubmit = (e) => {
    e.preventDefault();
    const clean = (value) =>
      value.replace(/[\u0000-\u001f\ud800-\udfff\ufffe\uffff]/gu, "").trim();
    applyLabels(labelSource, {
      displayName: clean($("imageAlias").value),
      channelAliases: [...$("channelAliases").querySelectorAll("input")].map(
        (el) => clean(el.value) || null,
      ),
    });
    for (const pane of Object.values(panes))
      if (pane.slideId === labelSource.id) pane.needsOpen = true;
    queueKey = "";
    $("labelsDialog").close();
    setupChanged("Image and channel names saved.");
  };
  $("builderName").onchange = (e) => {
    current.name = e.target.value.trim() || current.name;
    e.target.value = current.name;
    dirty();
  };
  $("useReference").onclick = () => setReference(selectedImages());
  $("addMoving").onclick = () => addMoving(selectedImages());
  $("removeJob").onclick = () => {
    $("jobOptions").open = false;
    removeSection(current);
  };
  $("builderRegistration").onclick = () => {
    if (!current.moving) chooseMoving(activeTargets()[0]?.[0]);
    updateSlides(true);
    showStep("registration", true);
  };
  $("cyclePreset").onchange = (e) => {
    current.cycleDefaults = e.target.checked;
    setNewRoundPreset(current, current.cycleDefaults);
    if (current.cycleDefaults && hasSection(current)) {
      current.referenceBox ||= fullBox(getSlide("reference"));
      current.mergeChannels = true;
    }
    dirty();
  };
}

function foldLibraryTray(fold) {
  $("libraryPanel").classList.toggle("tray-folded", fold);
  const toggle = $("libraryTrayToggle");
  toggle.setAttribute("aria-expanded", String(!fold));
  toggle.title = fold ? "Expand image library" : "Collapse image library";
  toggle.setAttribute("aria-label", toggle.title);
}

function renderSetup() {
  const inJobs = activeStep === "jobs";
  const slot = $(inJobs ? "jobsLibrarySlot" : "importLibrarySlot");
  if (
    ["jobs", "slides"].includes(activeStep) &&
    $("libraryPanel").parentElement !== slot
  ) {
    slot.append($("libraryPanel"));
    libraryGrid.setGridOption("rowDragEntireRow", inJobs);
    foldLibraryTray(
      inJobs && !!current.reference && matchMedia("(max-width: 790px)").matches,
    );
  }
  $("libraryView").querySelector('option[value="outside"]').hidden = inJobs;
  if (inJobs && outsideLibrary()) {
    $("libraryView").value = "all";
    libraryGrid.deselectAll();
  }
  const uses = imageJobs();
  const slides = [...app.slides.values()].filter(
    (s) => app.library.has(s.id) !== outsideLibrary(),
  );
  const key = JSON.stringify(
    slides.map((s) => [
      s.id,
      s.signature,
      uses.get(s.id),
      s.displayName,
      s.channelAliases,
      app.locations?.[s.id],
    ]),
  );
  if (libraryKey !== key) {
    libraryKey = key;
    libraryRows = slides.map((s) => ({
      ...fileDetails(
        app.locations?.[s.id] || s.path,
        !!s.cycleSources,
        !!(s.cycleSources && app.locations?.[s.id]),
      ),

      id: s.id,
      slide: s,
      jobs: uses.get(s.id) || [],
      name: slideLabel(s),
      channelCount: s.channels.length,
      detail: s.displayName
        ? s.title
        : format(s.width) + " × " + format(s.height) + " px · " + s.dtype,
      search: [
        slideLabel(s),
        s.title,
        s.path,
        app.locations?.[s.id],
        ...s.channels,
        ...(s.channelAliases || []),
      ].join(" "),
    }));
    libraryFilters.update(libraryRows);
    libraryGrid.setGridOption("rowData", libraryRows);
  }
  showLibraryCount();
  if (document.activeElement !== $("builderName"))
    $("builderName").value = current.name;
  $("builderName").disabled = !app.library.size && !hasSection(current);
  $("libraryNew").disabled = app.library.size < 2 || !hasSection(current);
  $("removeJob").disabled =
    !hasSection(current) &&
    regions.length === 1 &&
    !current.cycleDefaults &&
    current.name === "Job 1";
  if (inJobs) renderJobBoard();
  $("cyclePreset").checked = !!current.cycleDefaults;
  $("cyclePreset").disabled =
    (!app.library.size && !hasSection(current)) ||
    (!!app.token && !app.cyclicRegistration);
  $("cycleDefaultsHint").hidden = !current.cycleDefaults;
  setupButtons();
}
