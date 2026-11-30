"use strict";

const inspectedFits = new WeakMap();
let previewResult = null;
let pendingPreview = null;
let previewError = null;

function previewStages(t) {
  switch (t?.method) {
    case "spatiomic":
      return [
        ["phase", "1. Phase correlation"],
        ["final", "2. SIFT refinement"],
      ];
    case "valis-refine":
      return [
        ["landmarks", "1. " + transformLabel(t.transform)],
        ["final", "2. VALIS refinement"],
      ];
    case "valis-auto":
      return [["final", "VALIS similarity"]];
    default:
      return [["final", t ? transformLabel(t.transform) : "Landmarks"]];
  }
}

function previewChannel(side, slide, channel) {
  const display = panes[side].displays.get(slide.id);
  return display && display.dtype === slide.dtype
    ? "v1:" + JSON.stringify(visibleLayers(display))
    : String(slide.rgb ? 0 : matchChannel(slide, channel));
}

// For an adjacent-round comparison the previous image supplies the fixed crop,
// observations, channel and resolution, exactly as it does during export.
function previewInputs(r, id, scope, stage) {
  const entries = activeTargets(r);
  const index = entries.findIndex(([key]) => key === id);
  if (index < 0) return null;
  const [movingId, t] = entries[index];
  const prior = previousRound(r, id);
  const cumulative = !!prior && scope === "chain";
  const adjacent = !!prior && !cumulative;
  const fixedId = adjacent ? prior[0] : r.reference;
  const fixed = app.slides.get(fixedId),
    moving = app.slides.get(movingId);
  const links = cumulative ? entries.slice(0, index + 1) : [entries[index]];
  // Keep the worker's source records and effective settings, without queue
  // metadata, protocol names or assignments that cannot change this fit.
  const { schema, coordinates, targets, unanchoredLandmarkIds } = job(
    r,
    links,
    { includeLinks: false },
  );
  const doc = {
    schema,
    coordinates,
    sequenceMode: cumulative ? "previous" : "reference",
    reference: record(fixed),
    referenceBox: adjacent ? prior[1].box : r.referenceBox,
    landmarks: adjacent ? prior[1].points : r.landmarks,
    targets,
  };
  if (cumulative && unanchoredLandmarkIds?.length)
    doc.unanchoredLandmarkIds = unanchoredLandmarkIds;
  for (const t of targets) {
    delete t.protocolId;
    delete t.reviewedPlan;
    delete t.assigned;
  }
  for (const slide of [doc.reference, ...targets.map((t) => t.slide)]) {
    delete slide.displayName;
    delete slide.channelAliases;
  }
  const last = doc.targets.at(-1);
  if (adjacent) {
    last.referenceChannel = prior[1].movingChannel;
    last.referenceLevel = prior[1].movingLevel;
  }
  if (!cumulative) {
    const shared = new Set(doc.landmarks.map((p) => p.id));
    last.points = last.points.filter((p) => shared.has(p.id));
  }
  const observed = new Set(targets.flatMap((t) => t.points.map((p) => p.id)));
  doc.landmarks = doc.landmarks.filter((p) => observed.has(p.id));
  const payload = {
    job: doc,
    stage,
    channel: previewChannel("moving", moving, t.movingChannel),
    referenceChannel: previewChannel(
      "reference",
      fixed,
      doc.targets[0].referenceChannel,
    ),
  };
  // Older workstations can compute the manual stage as an ordinary one-stage
  // job. They do not know how to stop the spatiomic worker before SIFT.
  if (!app.stagedPreviews && stage === "landmarks") {
    last.method = "landmarks";
    delete payload.stage;
  }
  return { payload, fixed, moving, t, prior, cumulative, links };
}

function previewProblem(r, input, stage) {
  if (!app.token)
    return "Start the workstation to compute an alignment preview.";
  if (!input.payload.job.referenceBox)
    return "Set the fixed image crop in Landmark editor.";
  if (stage === "phase" && !app.stagedPreviews)
    return "Relaunch the workstation to preview the phase-correlation stage.";
  if (
    input.cumulative &&
    input.payload.job.unanchoredLandmarkIds?.length &&
    !app.roundLandmarks
  )
    return "Relaunch the workstation to preview landmarks placed between later rounds.";
  if (
    !app.cyclicRegistration &&
    (input.cumulative || input.links.some(([, t]) => t.method === "spatiomic"))
  )
    return "Relaunch the workstation to preview cyclic registration.";
  for (const [id, t] of input.links) {
    const name = slideLabel(app.slides.get(id));
    if (!t.box) return "Set the crop for " + name + " in Landmark editor.";
    const landmarks = landmarkProblem(r, id);
    if (landmarks) return name + " · " + landmarks + ".";
    if (
      t.method.startsWith("valis-") &&
      !app.valisWorker &&
      !(id === input.moving.id && stage === "landmarks")
    )
      return "Set up the VALIS worker to preview " + name + ".";
  }
  return "";
}

function previewFitLabel(r, id) {
  const stored = inspectedFits.get(r)?.get(id);
  if (!stored) return "";
  return stored.key === pairFitKey(r, id) ? stored.label : "";
}

function pairFitKey(r, id) {
  const doc = previewInputs(r, id, "pair", "final").payload.job;
  const t = doc.targets[0];
  return JSON.stringify([
    doc.reference.id,
    doc.referenceBox,
    doc.landmarks,
    id,
    t.box,
    t.points,
    t.method,
    t.transform,
    t.referenceLevel,
    t.movingLevel,
    t.referenceChannel,
    t.movingChannel,
  ]);
}

function previewDiagnostics(over, t, stage) {
  const items = [];
  let label = "";
  if (over.method === "spatiomic") {
    label =
      over.model === "phase translation"
        ? "Phase translation"
        : over.model === "homography"
          ? "Homography · " + over.featureInliers + " inliers"
          : "Translation fallback";
    items.push(label + ".");
    const scores = over.matchingSSIM;
    if (scores?.before != null && scores?.final != null)
      items.push(
        "Matching-image SSIM " +
          scores.before.toFixed(3) +
          " → " +
          scores.final.toFixed(3) +
          ".",
      );
  } else if (over.inliers != null) {
    label = "VALIS similarity · " + over.inliers + " inliers";
    items.push(
      label +
        ". Feature RMS " +
        over.featureRmsOverviewPixels.toFixed(2) +
        " matching-image pixels.",
    );
  }
  if (over.rmsMovingPixels != null) {
    const before = over.initialLandmarkRmsMovingPixels;
    const rms = over.rmsMovingPixels.toFixed(2);
    if (!label) label = transformLabel(t.transform) + " · RMS " + rms + " px";
    items.push(
      "Landmark RMS " +
        (before == null ? "" : before.toFixed(2) + " → ") +
        rms +
        " moving-image pixels.",
    );
  }
  if (over.needsReview) {
    items.push("Review this fit. " + over.reviewReason);
    label += " · review";
  }
  return {
    label: label || previewStages(t).find(([id]) => id === stage)?.[1],
    detail: items.join(" "),
  };
}

function renderPreviewPage() {
  const t = target();
  const hasPair = !!t && activeTargets().some(([id]) => id === current.moving);
  $("previewControls").hidden = !hasPair;
  if (!hasPair) {
    $("previewPair").textContent =
      "Assign a reference and a moving image in Jobs.";
    $("previewScopeNote").hidden =
      $("previewState").hidden =
      $("previewResult").hidden =
        true;
    return;
  }
  const stages = previewStages(t),
    select = $("previewStage");
  const stage = stages.some(([id]) => id === select.value)
    ? select.value
    : "final";
  selectOptions(
    select,
    stages.map(([id, name]) => option(id, name)),
    stage,
  );
  $("previewStageField").hidden = stages.length < 2;
  const prior = previousRound(current, current.moving);
  $("previewScopeField").hidden = !prior;
  if (!prior) $("previewScope").value = "pair";
  const input = previewInputs(
    current,
    current.moving,
    $("previewScope").value,
    stage,
  );
  $("previewPair").textContent =
    slideLabel(input.moving) + " aligned to " + slideLabel(input.fixed);
  const notes = [];
  if (prior && !input.cumulative)
    notes.push(
      "This pair compares the moving image with the previous round. Choose the composed view to see it on the section reference.",
    );
  else if (input.cumulative)
    notes.push(
      "Includes " +
        input.links.length +
        " successive alignments onto the section reference. Earlier rounds use their complete protocols.",
    );
  if (stages.length > 1)
    notes.push(
      stage === "final"
        ? "The final stage uses the first-stage fit for this pair."
        : "This preview stops after stage 1 of the selected pair.",
    );
  if (!prior && stages.length > 1)
    notes.push("Only this fixed and moving image pair is shown.");
  $("previewScopeNote").textContent = notes.join(" ");
  $("previewScopeNote").hidden = !notes.length;
  const key = JSON.stringify(input.payload);
  const ready = previewResult?.region === current && previewResult.key === key;
  const working =
    pendingPreview?.region === current && pendingPreview.key === key;
  const issue = previewProblem(current, input, stage);
  const error =
    previewError?.region === current && previewError.key === key
      ? previewError.message
      : "";
  $("preview").disabled = !!issue || !!pendingPreview;
  $("preview").textContent = working
    ? "Generating…"
    : ready
      ? "Regenerate preview"
      : "Generate preview";
  $("previewState").textContent =
    issue ||
    error ||
    (working
      ? "Computing this alignment…"
      : pendingPreview
        ? "Another preview is being computed."
        : "");
  $("previewState").hidden = !$("previewState").textContent;
  $("previewResult").hidden = !ready;
  if (ready) {
    const { over, detail } = previewResult;
    if ($("underlay").getAttribute("src") !== over.referenceUrl)
      $("underlay").src = over.referenceUrl;
    if ($("overlay").getAttribute("src") !== over.url)
      $("overlay").src = over.url;
    $("underlay").alt = "Fixed crop of " + slideLabel(input.fixed);
    $("overlay").alt = "Aligned crop of " + slideLabel(input.moving);
    $("residual").textContent = detail;
  }
}

async function showPreview() {
  const region = current,
    id = current.moving,
    token = app.token;
  const scope = $("previewScope").value,
    stage = $("previewStage").value;
  const input = previewInputs(region, id, scope, stage);
  if (!input || pendingPreview || previewProblem(region, input, stage)) return;
  const key = JSON.stringify(input.payload);
  const ticket = { region, id, scope, stage, token, key };
  pendingPreview = ticket;
  previewError = previewResult = null;
  app.preparing = true;
  app.previewAvailable = false;
  app.previewJob = region;
  app.previewMessage = "Computing preview · " + slideLabel(input.moving);
  updateActivity();
  render();
  try {
    const over = await request("/api/preview", input.payload);
    if (pendingPreview !== ticket) return;
    const latest =
      token === app.token &&
      regions.includes(region) &&
      previewInputs(region, id, scope, stage);
    if (!latest || JSON.stringify(latest.payload) !== key) {
      app.previewMessage = "Settings changed. Generate a new preview.";
      return;
    }
    const { detail } = previewDiagnostics(over, input.t, stage);
    previewResult = { ...ticket, over, detail };
    // An older workstation returns only the final (possibly composed) diagnostics.
    const pairs =
      over.pairFits ?? (input.cumulative ? [] : [{ ...over, slideId: id }]);
    if (!inspectedFits.has(region)) inspectedFits.set(region, new Map());
    const fits = inspectedFits.get(region);
    for (const fit of pairs) {
      const pairStage = fit.slideId === id ? stage : "final";
      const key = pairFitKey(region, fit.slideId);
      const existing = fits.get(fit.slideId);
      if (
        pairStage !== "final" &&
        existing?.key === key &&
        existing.stage === "final"
      )
        continue;
      const { label } = previewDiagnostics(
        fit,
        region.targets.get(fit.slideId),
        pairStage,
      );
      fits.set(fit.slideId, {
        key,
        stage: pairStage,
        label: (pairStage === "final" ? "" : "Stage 1 · ") + label,
      });
    }
    app.previewMessage =
      (over.needsReview ? "Preview needs review · " : "Preview ready · ") +
      slideLabel(input.moving);
    app.previewAvailable = true;
  } catch (error) {
    if (pendingPreview !== ticket) return;
    previewError = { ...ticket, message: error.message };
    app.previewMessage = "Preview failed · " + error.message;
  } finally {
    if (pendingPreview === ticket) {
      pendingPreview = null;
      app.preparing = false;
      updateActivity();
      render();
    }
  }
}

function resetPreview() {
  previewResult = pendingPreview = previewError = null;
  app.preparing = app.previewAvailable = false;
  app.previewMessage = "";
  $("previewScope").value = "pair";
  $("previewStage").replaceChildren();
  for (const image of [$("overlay"), $("underlay")])
    image.removeAttribute("src");
  $("previewResult").hidden = true;
}

function openReadyPreview() {
  const saved = previewResult;
  if (!saved) return;
  if (
    !regions.includes(saved.region) ||
    !activeTargets(saved.region).some(([id]) => id === saved.id)
  ) {
    resetPreview();
    updateActivity();
    return;
  }
  current = saved.region;
  chooseMoving(saved.id);
  updateSlides();
  showStep("preview", true);
  $("previewScope").value = saved.scope;
  $("previewStage").value = saved.stage;
  renderPreviewPage();
  if ($("previewResult").hidden) {
    app.previewAvailable = false;
    app.previewMessage = "Settings changed. Generate a new preview.";
    updateActivity();
  }
}
