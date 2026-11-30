"use strict";

// The worker receives effective, source-specific levels. The protocol keeps the
// requested levels so adding a shorter pyramid never changes other alignments.
const fitFields = ["method", "transform", "interpolation"];
const levelFields = ["referenceLevel", "movingLevel"];
const protocolFields = [...fitFields, ...levelFields];
const protocolDefaults = {
  method: "landmarks",
  transform: "tps",
  interpolation: "linear",
  referenceLevel: null,
  movingLevel: null,
};
const protocolPalette = [
  "#8dd8bd",
  "#dbaff3",
  "#f2bd78",
  "#88c7fa",
  "#eaa1b3",
  "#cfce85",
];

function availableProtocolColour(used) {
  let colour,
    i = 0;
  do {
    const code = Math.imul(i, 140861);
    colour =
      protocolPalette[i++] ||
      "#" +
        [0, 7, 14]
          .map((shift) => (104 + ((code >>> shift) & 127)).toString(16))
          .join("");
  } while (used.some((p) => p.colour.toLowerCase() === colour));
  return colour;
}

function addProtocol(
  region,
  source = region.protocols[0] || protocolDefaults,
  used = region.protocols,
) {
  let n = 1;
  while (used.some((p) => p.name === "Protocol " + n)) n++;
  const protocol = {
    id: newSectionId(),
    name: "Protocol " + n,
    colour: availableProtocolColour(used),
    ...Object.fromEntries(protocolFields.map((f) => [f, source[f] ?? null])),
  };
  region.protocols.push(protocol);
  return protocol;
}

function protocolFor(region, target) {
  return (
    region.protocols.find((p) => p.id === target?.protocolId) ||
    region.protocols[0]
  );
}

function levelLabel(level) {
  return level == null ? "Auto" : "L" + level;
}

function effectiveLevel(slide, level) {
  return level != null && level < (slide?.levels?.length ?? 0) ? level : null;
}

function protocolTargetLevels(region, movingId, p) {
  return {
    referenceLevel: effectiveLevel(
      app.slides.get(region.reference),
      p.referenceLevel,
    ),
    movingLevel: effectiveLevel(app.slides.get(movingId), p.movingLevel),
  };
}

function assignProtocol(region, movingId, id) {
  const protocol = region.protocols.find((p) => p.id === id);
  if (!protocol) throw Error("Unknown registration protocol.");
  const target = region.targets.get(movingId);
  target.protocolId = id;
  for (const field of fitFields) target[field] = protocol[field];
  Object.assign(target, protocolTargetLevels(region, movingId, protocol));
}

function validProtocol(p) {
  return (
    p &&
    typeof p.id === "string" &&
    !!p.id &&
    typeof p.name === "string" &&
    !!p.name.trim() &&
    p.name.length <= 120 &&
    validJobColour(p.colour) &&
    Object.hasOwn(registrationMethods, p.method) &&
    Object.hasOwn(minima, p.transform) &&
    ["linear", "nearest"].includes(p.interpolation) &&
    levelFields.every(
      (key) => p[key] === null || (Number.isSafeInteger(p[key]) && p[key] >= 0),
    )
  );
}

function updateProtocol(region, id, patch) {
  const protocol = region.protocols.find((p) => p.id === id);
  if (!protocol) throw Error("Unknown registration protocol.");
  const changes = Object.fromEntries(
    Object.entries(patch).filter(
      ([key]) => key === "name" || protocolFields.includes(key),
    ),
  );
  if (!validProtocol({ ...protocol, ...changes }))
    throw Error("Invalid registration protocol settings.");
  Object.assign(protocol, changes);
  for (const job of new Set([region, ...regions])) {
    if (!job.protocols.includes(protocol)) continue;
    for (const [movingId, t] of job.targets) {
      if (t.protocolId === id) assignProtocol(job, movingId, id);
    }
  }
}

function experimentProtocols() {
  return [...new Set(regions.flatMap((r) => r.protocols))];
}

function useProtocolForJob(r, p) {
  r.protocols = [p, ...r.protocols.filter((other) => other !== p)];
  for (const [id] of activeTargets(r)) assignProtocol(r, id, p.id);
}

// Old copies could have identical IDs but independently edited settings.
// Only experiments explicitly saved with shared identities may link those IDs.
function restoreProtocolSharing(jobs, shared) {
  const seen = new Map();
  for (const r of jobs) {
    r.protocols = r.protocols.map((p) => {
      const known = seen.get(p.id);
      if (known && shared) {
        if (
          ["name", "colour", ...protocolFields].some((f) => p[f] !== known[f])
        )
          throw Error(
            "A shared protocol has conflicting settings across jobs.",
          );
        return known;
      }
      if (known) {
        const oldId = p.id;
        p.id = newSectionId();
        for (const t of r.targets.values())
          if (t.protocolId === oldId) t.protocolId = p.id;
      }
      seen.set(p.id, p);
      return p;
    });
  }
}

function removeProtocol(region, id) {
  const index = region.protocols.findIndex((p) => p.id === id);
  if (
    index <= 0 ||
    [...region.targets.values()].some((t) => t.protocolId === id)
  )
    return false;
  region.protocols.splice(index, 1);
  return true;
}

// The preset applies to future rounds. Preserve already assigned rounds,
// including rounds whose protocol has subsequently been customised.
function setNewRoundPreset(region, enabled) {
  const method = enabled ? "spatiomic" : "landmarks";
  const first = region.protocols[0];
  if (first.method === method) return;
  if (
    !regions.some((r) => r !== region && r.protocols.includes(first)) &&
    ![...region.targets.values()].some((t) => t.protocolId === first.id)
  ) {
    updateProtocol(region, first.id, { method });
    return;
  }
  const next =
    region.protocols.find((p) => p.method === method) ||
    addProtocol(region, { ...protocolDefaults, method });
  region.protocols.splice(region.protocols.indexOf(next), 1);
  region.protocols.unshift(next);
}

// Older protocols stored levels on pairs. Reuse each distinct combination
// across shared jobs, including jobs that have only picked a default so far.
function restoreLegacyProtocol(region, base, saved, groups) {
  let group = groups.get(base.id);
  if (!group) {
    group = { base, variants: [] };
    groups.set(base.id, group);
  } else if (
    ["name", "colour", ...fitFields].some((f) => base[f] !== group.base[f])
  ) {
    throw Error("A shared protocol has conflicting settings across jobs.");
  }
  const members = [...region.targets.values()].filter(
    (t) => t.protocolId === base.id,
  );
  if (!members.length) region.protocols.push(group.base);
  for (const t of members) {
    let variant = group.variants.find((v) =>
      levelFields.every((f) => v[f] === (t[f] ?? null)),
    );
    if (!variant) {
      variant = group.base;
      if (group.variants.length) {
        const suffix =
          " · " + levelFields.map((f) => levelLabel(t[f])).join("/");
        variant = {
          ...base,
          id: newSectionId(),
          name: base.name.slice(0, 120 - suffix.length) + suffix,
          colour: availableProtocolColour([
            ...saved,
            ...[...groups.values()].flatMap((g) => g.variants),
          ]),
        };
      }
      for (const f of levelFields) variant[f] = t[f] ?? null;
      group.variants.push(variant);
    }
    if (!region.protocols.includes(variant)) region.protocols.push(variant);
    t.protocolId = variant.id;
  }
}

function restoreProtocols(region, saved, legacyVariants = new Map()) {
  if (saved === undefined) {
    // Older jobs only store effective settings on the individual alignments.
    region.protocols = [];
    for (const [id, t] of region.targets) {
      const same = region.protocols.find((p) =>
        protocolFields.every((f) => p[f] === (t[f] ?? null)),
      );
      assignProtocol(region, id, (same || addProtocol(region, t)).id);
    }
    if (!region.protocols.length) addProtocol(region);
    if (region.cycleDefaults) setNewRoundPreset(region, true);
    return;
  }
  if (
    !Array.isArray(saved) ||
    !saved.length ||
    !saved.every(
      (p) =>
        p &&
        validProtocol({ referenceLevel: null, movingLevel: null, ...p }) &&
        Object.hasOwn(p, "referenceLevel") === Object.hasOwn(p, "movingLevel"),
    ) ||
    new Set(saved.map((p) => p.id)).size !== saved.length
  )
    throw Error("Invalid saved registration protocols.");
  region.protocols = [];
  for (const p of saved) {
    const base = Object.fromEntries(
      ["id", "name", "colour", ...protocolFields].map((f) => [f, p[f] ?? null]),
    );
    if (Object.hasOwn(p, "referenceLevel")) region.protocols.push(base);
    else restoreLegacyProtocol(region, base, saved, legacyVariants);
  }
  for (const [id, t] of region.targets) {
    const protocol = region.protocols.find((p) => p.id === t.protocolId);
    if (
      !protocol ||
      !fitFields.every((f) => t[f] === protocol[f]) ||
      Object.entries(protocolTargetLevels(region, id, protocol)).some(
        ([f, level]) => (t[f] ?? null) !== level,
      )
    )
      throw Error(
        "A moving image’s settings do not match its saved registration protocol.",
      );
  }
}
