"use strict";

function renderJobNavigator(step, jobs) {
  const host = $(step + "JobNav");
  if (!host) return;
  host.hidden = step === "slides" && !sectionJobs().length;
  if (!host.firstElementChild) {
    host.className = "job-navigator";
    host.setAttribute("role", "group");
    host.setAttribute("aria-label", "Job navigation");
    const tab = node("span", undefined, "job-colour-tab");
    const label = node("label", "Job");
    const count = node("strong");
    tab.append(label, count);
    const select = node("select");
    select.id =
      { jobs: "builderJob", output: "outputRegion" }[step] ||
      step + "JobSelect";
    select.className = "plan-job-select";
    label.htmlFor = select.id;
    function change(id) {
      const r = regions.find((r) => r.id === id);
      if (!r || r === current) return;
      current = r;
      $("jobOptions").open = false;
      $("builderStatus").textContent = "";
      updateSlides();
      if (step === "queue") {
        const card = [...$("queueList").children].find(
          (c) => c.dataset.jobId === id,
        );
        card?.scrollIntoView({ block: "nearest" });
      }
    }
    select.onchange = () => change(select.value);
    host.append(tab, select);
    for (const [offset, name] of [
      [-1, "Previous job"],
      [1, "Next job"],
    ]) {
      const button = action(
        "",
        () => {
          const adjacent = select.options[select.selectedIndex + offset];
          if (adjacent) change(adjacent.value);
        },
        name,
      );
      button.title = name;
      button.className = offset < 0 ? "previous-job" : "next-job";
      button.append(planIcon("chevron"));
      host.append(button);
    }
  }
  const select = host.querySelector("select"),
    index = jobs.indexOf(current);
  selectOptions(
    select,
    jobs.length
      ? jobs.map((r) =>
          option(r.id, r.name + (hasSection(r) ? "" : " (draft)")),
        )
      : [option("", "Create a job in Jobs")],
    index < 0 ? "" : current.id,
  );
  select.disabled = jobs.length < 2;
  tintJobOptions(select, jobs);
  host.style.setProperty(
    "--job-colour",
    index < 0 ? "#a4b7b5" : current.colour,
  );
  host.querySelector(".job-colour-tab strong").textContent =
    index + 1 + " / " + jobs.length;
  host.querySelector(".previous-job").disabled = index <= 0;
  host.querySelector(".next-job").disabled =
    index < 0 || index >= jobs.length - 1;
}

function reviewSignature(r, id) {
  const t = r.targets.get(id);
  const prev = previousRound(r, id);
  const fixed = prev ? prev[0] : r.reference;
  const fixedChannel = prev ? prev[1].movingChannel : t.referenceChannel;
  const fixedLevel = prev ? prev[1].movingLevel : t.referenceLevel;
  const protocol = protocolFor(r, t);
  const requestedFixed = prev
    ? protocolFor(r, prev[1]).movingLevel
    : protocol.referenceLevel;
  const linkedIds = (links) => links.map((l) => l.id);
  return JSON.stringify([
    r.reference,
    fixed,
    id,
    r.sequenceMode,
    t.protocolId,
    t.method,
    minimumPairs(t) ? t.transform : null,
    t.interpolation,
    fixedLevel,
    t.movingLevel,
    t.method === "landmarks" ? null : [fixedChannel, t.movingChannel],
    linkedIds(linksFor(r, fixed)),
    linkedIds(t.linkedImages),
    // Older reviews remain valid for pairs sampling the levels they requested.
    ...(requestedFixed !== (fixedLevel ?? null) ||
    protocol.movingLevel !== (t.movingLevel ?? null)
      ? [[requestedFixed, protocol.movingLevel]]
      : []),
  ]);
}
function planReviewed(r, id) {
  const t = r.targets.get(id);
  return !!t?.reviewedPlan && t.reviewedPlan === reviewSignature(r, id);
}

function landmarkProblem(r, id) {
  const t = r.targets.get(id),
    needed = minimumPairs(t);
  if (!needed) return "";
  const prev = previousRound(r, id);
  const fixed = new Map(
    (prev ? prev[1].points : r.landmarks).map((p) => [p.id, p.point]),
  );
  const matched = t.points.filter((p) => fixed.has(p.id));
  const missing = needed - matched.length;
  if (missing > 0)
    return (
      missing +
      " more landmark " +
      (missing === 1 ? "pair" : "pairs") +
      (prev ? " shared with the preceding round" : "")
    );
  for (const [side, coords] of [
    ["fixed", matched.map((p) => fixed.get(p.id))],
    ["moving", matched.map((p) => p.point)],
  ]) {
    if (new Set(coords.map((p) => p.join(","))).size !== coords.length)
      return "Separate overlapping " + side + " landmarks";
    if (needed >= 3) {
      const [[x, y], [a, b]] = coords;
      if (coords.every(([u, v]) => (a - x) * (v - y) === (b - y) * (u - x)))
        return "Spread the " + side + " landmarks beyond one line";
    }
  }
  return "";
}

function pairInputProblem(r, id) {
  const prev = previousRound(r, id);
  if (!(prev ? prev[1].box : r.referenceBox)) return "Set the fixed image crop";
  if (!r.targets.get(id).box) return "Set the moving image crop";
  return landmarkProblem(r, id);
}

function goToAlignment(step, r, id) {
  current = r;
  if (id) chooseMoving(id);
  updateSlides(true);
  showStep(step, true);
}

function renderWorkflowGuide(step, jobs, entries) {
  const host = $(step + "Guide");
  if (!host) return;
  const queued = step === "queue" || step === "output";
  const tracked = queued ? jobs.filter((r) => r.enabled) : jobs;
  const pairs = [];
  for (const r of tracked) {
    for (const [id] of activeTargets(r))
      pairs.push({ r, id, index: pairs.length });
  }
  const outstanding = pairs.filter((p) => !planReviewed(p.r, p.id));
  const pendingJobs = new Set(outstanding.map((p) => p.r));
  for (const r of tracked) if (!activeTargets(r).length) pendingJobs.add(r);
  const totalJobs = tracked.length;
  const reviewed = `${pairs.length - outstanding.length}/${pairs.length} pairs reviewed · ${totalJobs - pendingJobs.size}/${totalJobs} jobs fully reviewed`;
  const t = target(),
    id = current.moving;
  const currentPair = !!t && entries.some(([key]) => key === id);
  const buttons = [];
  let state = "ready",
    title,
    detail = "";
  const button = (name, fn) => buttons.push([name, fn]);
  function nextPair(list, dest, label) {
    const start = pairs.findIndex((p) => p.r === current && p.id === id);
    const next = list.find((p) => p.index > start) || list[0];
    if (next && (next.r !== current || next.id !== id || step !== dest))
      button(label, () => goToAlignment(dest, next.r, next.id));
  }
  if (step === "jobs") {
    const ready = current.reference && entries.length;
    title = ready ? "Pairs assigned" : "Assign images";
    state = ready ? "ready" : "stop";
    detail = ready
      ? entries.length +
        (entries.length === 1 ? " moving image" : " moving images") +
        " in this job."
      : current.reference
        ? "Add a moving image to configure registration."
        : "Choose a reference image, then add moving images.";
  } else if (step === "registration") {
    const done = currentPair && planReviewed(current, id);
    state = !currentPair ? "stop" : done ? "ready" : "review";
    title = !currentPair
      ? "Pair needed"
      : done
        ? "Pair reviewed"
        : "Review this pair";
    detail = pairs.length
      ? "Experiment · " + reviewed
      : "No pairs assigned in this experiment.";
    if (currentPair)
      button(done ? "Reopen review" : "Mark pair reviewed", () => {
        if (done) delete t.reviewedPlan;
        else t.reviewedPlan = reviewSignature(current, id);
        dirty();
      });
    if (!currentPair) button("Assign images", () => openSetup(current));
    nextPair(outstanding, "registration", "Next unreviewed");
  } else if (step === "editor" || step === "preview") {
    const problem = currentPair
      ? pairInputProblem(current, id)
      : "Assign a moving image in Jobs";
    state = problem ? "stop" : "ready";
    title = problem ? "Inputs needed" : "Pair inputs ready";
    detail =
      problem ||
      (minimumPairs(t)
        ? linkPairCount(current, id) + " landmark pairs · both crops set."
        : "Both crops set · automatic matching.");
    if (step === "preview" && problem && currentPair)
      button("Open landmark editor", () =>
        goToAlignment("editor", current, id),
      );
    if (!currentPair) button("Assign images", () => openSetup(current));
    if (step === "editor") {
      const unfinished = pairs.filter((p) => pairInputProblem(p.r, p.id));
      if (pairs.length > 1)
        detail += ` · ${pairs.length - unfinished.length}/${pairs.length} pairs ready in the experiment`;
      nextPair(unfinished, "editor", "Next unfinished pair");
    }
    if (currentPair && !planReviewed(current, id))
      button("Review registration", () =>
        goToAlignment("registration", current, id),
      );
  } else {
    const included = jobs.filter((r) => r.enabled);
    const issues = included.flatMap((r) => {
      const problems = sectionIssues(r);
      const folder = folderProblem(r, jobs);
      if (folder) problems.push({ message: folder, step: "output" });
      return problems.map((item) => ({ r, ...item }));
    });
    const first = issues[0];
    if (first) {
      state = "stop";
      title = "Run blocked";
      detail = first.r.name + " · " + first.message;
      button("Resolve issue", () =>
        goToAlignment(
          first.step || "editor",
          first.r,
          first.id || activeTargets(first.r)[0]?.[0],
        ),
      );
    } else if (!included.length) {
      state = "stop";
      title = "No jobs included";
      detail = "Include a job in the queue to run the experiment.";
    } else if (!experimentSettings.name.trim()) {
      state = "stop";
      title = "Experiment name needed";
      detail = "Name this experiment in Output & run.";
      button("Name experiment", () => {
        showStep("output", true);
        $("experimentName").focus();
      });
    } else if (outstanding.length) {
      state = "review";
      title = "Review recommended";
      detail = "Included queue · " + reviewed;
    } else {
      title = "Inputs ready";
      detail =
        "Included queue · " +
        reviewed +
        (app.token ? "" : " · Save the experiment to run on a workstation.");
    }
    if (outstanding.length)
      nextPair(outstanding, "registration", "Review next pair");
  }
  // Data can change while the same action retains its label (e.g. queue reorder).
  // Refresh its callback while preserving the focused button.
  host.className = "workflow-guide " + state;
  if (!host.firstElementChild) {
    const summary = node("span");
    summary.setAttribute("role", "status");
    host.append(
      node("strong"),
      summary,
      node("div", undefined, "guide-actions"),
    );
  }
  if (host.children[0].textContent !== title)
    host.children[0].textContent = title;
  if (host.children[1].textContent !== detail)
    host.children[1].textContent = detail;
  const actions = host.lastElementChild;
  buttons.forEach(([label, fn], i) => {
    let el = actions.children[i];
    if (!el) {
      el = action(label, fn);
      actions.append(el);
    }
    el.textContent = label;
    el.onclick = fn;
  });
  while (actions.children.length > buttons.length)
    actions.lastElementChild.remove();
}
