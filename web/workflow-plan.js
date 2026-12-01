"use strict";

// Use the same order, fixed image and linked files as the Jobs board and worker.
function protocolStages(t) {
  return registrationMethods[t.method].stages.map((stage) => {
    if (stage === "landmarkStage")
      return transformLabel(t.transform) + " landmarks";
    if (stage === "siftStage") return "SIFT refinement";
    return registrationMethods[t.method].matchingTitle;
  });
}

function protocolLabel(protocol) {
  const label = node("span", protocol.name, "protocol-label");
  label.style.setProperty("--protocol-colour", protocol.colour);
  label.title = registrationMethods[protocol.method].label;
  return label;
}

function planLinkedFiles(links, owner) {
  const details = node("details", undefined, "plan-links-summary");
  details.dataset.owner = owner;
  const count = links.length;
  const caption = node("summary");
  caption.append(
    planIcon("link"),
    document.createTextNode(
      count + (count === 1 ? " linked image" : " linked images"),
    ),
  );
  details.append(caption);
  const list = node("ul");
  for (const link of links)
    list.append(node("li", slideLabel(app.slides.get(link.id))));
  details.append(list);
  return details;
}

function createStagePlan(panel, step) {
  panel.classList.add("stage-plan");
  const heading = node("header", undefined, "stage-plan-header");
  heading.append(node("h2", "Registration plan"));
  const toggle = action("Choose pair", () => {
    panel.classList.toggle("mobile-expanded");
    updatePlanDisclosure(panel);
  });
  toggle.className = "plan-toggle";
  toggle.setAttribute("aria-controls", step + "PlanContents");
  heading.append(toggle, node("span", undefined, "plan-selection"));
  const job = node("div");
  job.id = step + "JobNav";
  const body = node("div", undefined, "stage-plan-body");
  const footer = node("div", undefined, "stage-plan-footer");
  const destinations = {
    registration: [
      ["Edit in Jobs", "jobs"],
      ["Landmark editor", "editor"],
      ["Preview", "preview"],
    ],
    editor: [
      ["Registration settings", "registration"],
      ["Preview", "preview"],
    ],
    preview: [
      ["Registration settings", "registration"],
      ["Landmark editor", "editor"],
    ],
  };
  for (const [name, dest] of destinations[step])
    footer.append(action(name, () => showStep(dest, true)));
  const contents = node("div", undefined, "stage-plan-contents");
  contents.id = step + "PlanContents";
  contents.append(body, footer);
  const guide = node("div", undefined, "workflow-guide");
  guide.id = step + "Guide";
  panel.append(heading, job, guide, contents);
  updatePlanDisclosure(panel);
}

function updatePlanDisclosure(panel) {
  const open = panel.classList.contains("mobile-expanded");
  const toggle = panel.querySelector(".plan-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide plan" : "Choose pair";
}

function roundPlanSummary(step, id, t, previous) {
  const slide = app.slides.get(id);
  const fixed = previous ? app.slides.get(previous[0]) : getSlide("reference");
  const fixedChannel = previous
    ? previous[1].movingChannel
    : t.referenceChannel;
  const fixedLevel = previous ? previous[1].movingLevel : t.referenceLevel;
  const channel = (s, n) =>
    s.rgb ? "Luminance" : channelLabel(s, matchChannel(s, n));
  return {
    id,
    name: slideLabel(slide),
    signature: slide.signature,
    box: t.box,
    channel: thumbChannel(slide, "moving"),
    linked: t.linkedImages,
    protocol: protocolFor(current, t),
    stages: protocolStages(t),
    fixed: slideLabel(fixed),
    fit: step === "preview" ? previewFitLabel(current, id) : "",
    check:
      step === "registration"
        ? planReviewed(current, id)
          ? "Reviewed"
          : "Needs review"
        : pairInputProblem(current, id) || "Inputs ready",
    levels: levelLabel(fixedLevel) + " / " + levelLabel(t.movingLevel),
    channels:
      t.method === "landmarks"
        ? null
        : channel(fixed, fixedChannel) +
          " / " +
          channel(slide, t.movingChannel),
    pairs: minimumPairs(t)
      ? linkPairCount(current, id) +
        " of " +
        minimumPairs(t) +
        " required pairs"
      : null,
    resampling: t.interpolation === "linear" ? "Linear" : "Nearest neighbour",
  };
}

function stageRoundRow(panel, step, r, i) {
  const slide = app.slides.get(r.id);
  const row = node("li"),
    selectRound = action(
      "",
      () => {
        if (matchMedia("(max-width: 790px)").matches) {
          panel.classList.remove("mobile-expanded");
          updatePlanDisclosure(panel);
          panel.querySelector(".plan-toggle").focus({ preventScroll: true });
        }
        if (current.moving !== r.id) {
          chooseMoving(r.id);
          updateSlides(true);
        }
      },
      "Moving " +
        (i + 1) +
        ", " +
        r.name +
        ", aligns to " +
        r.fixed +
        ", " +
        [r.protocol.name, ...r.stages, r.fit, r.check]
          .filter(Boolean)
          .join(", "),
    );
  selectRound.dataset.planRound = r.id;
  const info = node("span", undefined, "plan-round-info");
  const metadata = node("span", undefined, "plan-round-meta");
  metadata.append(
    node("span", "Moving " + (i + 1), "round-order"),
    protocolLabel(r.protocol),
  );
  info.append(
    metadata,
    node("strong", r.name),
    node("span", "Aligns to " + r.fixed, "plan-detail"),
    node("span", r.stages.join(" → "), "plan-stage-list"),
  );
  if (r.fit) info.append(node("span", "Preview fit · " + r.fit, "plan-fit"));
  info.append(
    node(
      "span",
      r.check,
      "pair-check " +
        (["Reviewed", "Inputs ready"].includes(r.check)
          ? "ready"
          : step === "registration"
            ? "pending"
            : "stop"),
    ),
  );
  selectRound.append(thumbnail(slide, r.box, "moving", !r.box), info);
  row.append(selectRound);
  if (step === "registration") {
    const details = node("details", undefined, "pair-settings-summary");
    details.dataset.owner = "settings/" + r.id;
    details.append(node("summary", "Pair settings"));
    const facts = node("dl");
    for (const [label, value] of [
      ["Fixed / moving levels", r.levels],
      ["Fixed / moving channels", r.channels],
      ["Landmarks", r.pairs],
      ["Resampling", r.resampling],
    ]) {
      if (value) facts.append(node("dt", label), node("dd", value));
    }
    details.append(facts);
    row.append(details);
  }
  if (r.linked.length) row.append(planLinkedFiles(r.linked, r.id));
  return row;
}

function renderStagePlan(step, jobs, entries) {
  const panel = $(step + "Plan");
  if (!panel.childElementCount) createStagePlan(panel, step);
  const ref = app.slides.get(current.reference);
  const body = panel.querySelector(".stage-plan-body");
  panel.querySelector(".plan-selection").textContent =
    current.moving && entries.length
      ? slideLabel(app.slides.get(current.moving))
      : "No moving image assigned";
  const reference = ref && {
    id: ref.id,
    name: slideLabel(ref),
    signature: ref.signature,
    box: current.referenceBox,
    linked: current.referenceLinkedImages,
    channel: thumbChannel(ref, "reference"),
  };
  const rounds = entries.map(([id, t], i) => {
    const previous =
      current.sequenceMode === "previous" && i > 0 ? entries[i - 1] : null;
    return roundPlanSummary(step, id, t, previous);
  });
  const linkNames = (links) =>
    links.map((l) => slideLabel(app.slides.get(l.id)));
  const key = JSON.stringify([
    current.id,
    current.sequenceMode,
    !!app.token,
    reference,
    rounds,
    reference && linkNames(reference.linked),
    ...rounds.map((r) => linkNames(r.linked)),
  ]);
  if (key !== body.dataset.key) {
    const focused =
      document.activeElement?.closest("[data-plan-round]")?.dataset.planRound;
    const expanded = new Set(
      [...body.querySelectorAll("details[open]")].map((e) => e.dataset.owner),
    );
    const scroll = body.querySelector(".plan-rounds")?.scrollTop || 0;
    body.dataset.key = key;
    body.replaceChildren();
    if (ref) {
      const referenceBlock = node("div", undefined, "plan-reference");
      const refText = node("div");
      refText.append(
        node("small", "Section reference"),
        node("strong", reference.name),
        node("span", cropDetail(ref, reference.box), "plan-detail"),
      );
      referenceBlock.append(
        thumbnail(ref, reference.box, "reference", !reference.box),
        refText,
      );
      body.append(referenceBlock);
      if (reference.linked.length)
        body.append(planLinkedFiles(reference.linked, ref.id));
    }
    if (!rounds.length) {
      body.append(
        node(
          "p",
          ref
            ? "Add moving images in Jobs to configure an alignment."
            : "Choose a reference and moving image in Jobs to build the plan.",
          "empty-plan",
        ),
      );
    } else {
      const title = node("h3", "Moving images", "plan-list-heading");
      title.append(
        node(
          "small",
          current.sequenceMode === "previous"
            ? "Previous round"
            : "Section reference",
        ),
      );
      const list = node("ol", undefined, "plan-rounds");
      list.append(...rounds.map((r, i) => stageRoundRow(panel, step, r, i)));
      body.append(title, list);
      list.scrollTop = scroll;
    }
    for (const el of body.querySelectorAll("details"))
      el.open = expanded.has(el.dataset.owner);
    const restored = [...body.querySelectorAll("[data-plan-round]")].find(
      (el) => el.dataset.planRound === focused,
    );
    restored?.focus({ preventScroll: true });
  }
  for (const btn of body.querySelectorAll("[data-plan-round]")) {
    const selected = btn.dataset.planRound === current.moving;
    if (selected && btn.getAttribute("aria-pressed") !== "true") {
      const list = btn.closest("ol"),
        bounds = list.getBoundingClientRect(),
        row = btn.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom)
        list.scrollTop += row.bottom - bounds.bottom;
    }
    btn.setAttribute("aria-pressed", String(selected));
  }
}

function renderProtocolSettings(t, entries) {
  const section = $("protocolAssignment");
  section.hidden = !t;
  $("newProtocol").disabled = !t;
  $("protocolOptions").hidden = !t;
  const jobs = sectionJobs();
  $("applyAllProtocols").hidden = $("shareProtocol").hidden =
    !t || jobs.length < 2;
  if (!t) return;
  const protocol = protocolFor(current, t);
  renderShareChoices(protocol);
  const catalogue = experimentProtocols();
  const users = regions.filter((r) =>
    activeTargets(r).some(([, v]) => v.protocolId === protocol.id),
  );
  const count = users.reduce(
    (n, r) =>
      n +
      activeTargets(r).filter(([, v]) => v.protocolId === protocol.id).length,
    0,
  );
  $("protocolEditor").style.setProperty("--protocol-colour", protocol.colour);
  const applied = regions.every(
    (r) =>
      r.protocols[0] === protocol &&
      activeTargets(r).every(([, round]) => round.protocolId === protocol.id),
  );
  $("applyAllProtocols").disabled = applied;
  $("applyAllProtocols").textContent = applied
    ? "Applied to all jobs"
    : "Apply to all jobs";
  $("applyAllProtocols").title =
    "Set " +
    protocol.name +
    " as the default and assign it to every pair in all " +
    jobs.length +
    " jobs, including held jobs.";
  const picker = $("pairProtocol");
  picker.title = protocol.name;
  selectOptions(
    picker,
    [
      ...current.protocols,
      ...catalogue.filter((p) => !current.protocols.includes(p)),
    ].map((p) => {
      const owner = regions.find((r) => r.protocols.includes(p));
      const source = !current.protocols.includes(p)
        ? " · from " + owner.name
        : p === current.protocols[0]
          ? " · job default"
          : "";
      return option(p.id, p.name + source);
    }),
    protocol.id,
  );
  picker.disabled = catalogue.length === 1;
  $("applyJobProtocol").hidden =
    current.protocols[0] === protocol &&
    entries.every(([, v]) => v.protocolId === protocol.id);
  const name = $("protocolName");
  if (document.activeElement !== name) name.value = protocol.name;
  const unused = current.protocols
    .slice(1)
    .filter((p) => !entries.some(([, round]) => round.protocolId === p.id));
  const list = $("unusedProtocols");
  const unusedKey = JSON.stringify(unused.map((p) => [p.id, p.name]));
  if (unusedKey !== list.dataset.key) {
    list.dataset.key = unusedKey;
    list.replaceChildren(
      ...unused.map((p) =>
        action("Remove " + p.name + " from this job", () => {
          if (removeProtocol(current, p.id)) {
            dirty();
            ($("protocolOptions").hidden
              ? $("newProtocol")
              : $("protocolOptions").querySelector("summary")
            ).focus();
          }
        }),
      ),
    );
  }
  $("protocolScope").textContent =
    "Edits apply to " +
    count +
    (count === 1 ? " alignment" : " alignments") +
    " across " +
    users.length +
    (users.length === 1 ? " job." : " jobs.");
  $("protocolScope").title = users.map((r) => r.name).join(", ");
}

function renderShareChoices(protocol) {
  const other = sectionJobs().filter((r) => r !== current);
  const choices = other.map((r) => {
    const entries = activeTargets(r);
    return {
      id: r.id,
      name: r.name,
      count: entries.length,
      shared:
        r.protocols[0] === protocol &&
        entries.every(([, t]) => t.protocolId === protocol.id),
    };
  });
  const list = $("shareJobChoices");
  const key = JSON.stringify([current.id, protocol.id, choices]);
  $("shareProtocolLabel").textContent =
    "Use " +
    protocol.name +
    " for all current and future pairs in the selected jobs.";
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  list.replaceChildren(
    ...choices.map((job) => {
      const label = node("label");
      const box = node("input");
      box.type = "checkbox";
      box.value = job.id;
      box.disabled = job.shared;
      label.append(
        box,
        document.createTextNode(
          job.name +
            " · " +
            job.count +
            (job.count === 1 ? " pair" : " pairs") +
            (job.shared ? " · already applied" : ""),
        ),
      );
      return label;
    }),
  );
  $("shareJobApply").disabled = true;
}

function initProtocolSettings() {
  $("applyAllProtocols").onclick = () => {
    if (!target()) return;
    const protocol = protocolFor(current, target());
    for (const r of regions) useProtocolForJob(r, protocol);
    dirty();
  };
  $("shareJobChoices").onchange = () => {
    $("shareJobApply").disabled =
      !$("shareJobChoices").querySelector("input:checked");
  };
  $("shareJobApply").onclick = () => {
    if (!target()) return;
    const protocol = protocolFor(current, target());
    const selected = new Set(
      [...$("shareJobChoices").querySelectorAll("input:checked:enabled")].map(
        (e) => e.value,
      ),
    );
    for (const r of sectionJobs())
      if (r !== current && selected.has(r.id)) useProtocolForJob(r, protocol);
    dirty();
    $("shareProtocol").querySelector("summary").focus();
  };
  $("protocolName").onchange = (e) => {
    if (!target()) return;
    const protocol = protocolFor(current, target());
    const name = e.target.value.trim() || protocol.name;
    e.target.value = name;
    updateProtocol(current, protocol.id, { name });
    dirty();
  };
  $("pairProtocol").onchange = (e) => {
    if (!target()) return;
    const protocol = experimentProtocols().find((p) => p.id === e.target.value);
    if (!protocol) return;
    if (!current.protocols.includes(protocol)) current.protocols.push(protocol);
    assignProtocol(current, current.moving, protocol.id);
    dirty();
  };
  $("applyJobProtocol").onclick = () => {
    if (!target()) return;
    const p = protocolFor(current, target());
    useProtocolForJob(current, p);
    dirty();
  };
  $("newProtocol").title =
    "Create a separate protocol for the selected alignment";
  $("newProtocol").onclick = () => {
    if (!target()) return;
    const protocol = addProtocol(
      current,
      protocolFor(current, target()),
      experimentProtocols(),
    );
    assignProtocol(current, current.moving, protocol.id);
    dirty();
    $("registrationMethod").focus();
  };
}
