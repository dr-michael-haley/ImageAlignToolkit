"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

// Run the editor's static scripts with a small workspace and no browser.
function workspace() {
  const regions = [];
  const slides = new Map(
    ["reference", "a", "b", "flat"].map((id) => [
      id,
      {
        levels:
          id === "flat"
            ? [[10, 10]]
            : [
                [20, 20],
                [10, 10],
              ],
      },
    ]),
  );
  const context = vm.createContext({
    regions,
    app: { slides },
    crypto: webcrypto,
    format: (value) => value.toLocaleString("en-GB"),
    minima: { tps: 3 },
    activeTargets: (r) => [...r.targets],
  });
  for (const file of ["experiment.js", "protocols.js"])
    vm.runInContext(
      fs.readFileSync(path.join(__dirname, "web", file), "utf8"),
      context,
    );
  return context;
}

const oldProtocol = {
  id: "shared",
  name: "Tissue",
  colour: "#8dd8bd",
  method: "landmarks",
  transform: "tps",
  interpolation: "linear",
};

function section(inputs) {
  return {
    reference: "reference",
    protocols: [],
    targets: new Map(
      inputs.map(([id, level]) => [
        id,
        {
          protocolId: oldProtocol.id,
          method: "landmarks",
          transform: "tps",
          interpolation: "linear",
          referenceLevel: 1,
          movingLevel: level,
        },
      ]),
    ),
  };
}

test("older shared protocols preserve distinct levels across jobs and a saved default without pairs", () => {
  const w = workspace(),
    groups = new Map();
  const empty = section([]),
    first = section([
      ["a", 1],
      ["b", 0],
    ]),
    second = section([["a", 0]]);
  w.regions.push(empty, first, second);
  for (const r of w.regions) w.restoreProtocols(r, [oldProtocol], groups);
  w.restoreProtocolSharing(w.regions, true);
  assert.equal(empty.protocols[0], first.protocols[0]);
  assert.equal(empty.protocols[0].movingLevel, 1);
  assert.equal(first.protocols.length, 2);
  const independent = first.protocols[1];
  assert.equal(second.protocols[0], independent);
  assert.equal(first.targets.get("b").protocolId, independent.id);
  w.updateProtocol(second, independent.id, { movingLevel: null });
  assert.equal(first.targets.get("b").movingLevel, null);
  assert.equal(first.targets.get("a").movingLevel, 1);
});

test("applying a level to a shorter pyramid preserves the shared request on save and reopen", () => {
  const w = workspace();
  const first = section([["a", 1]]),
    second = section([["flat", null]]);
  first.targets.get("a").movingChannel = 2;
  second.targets.get("flat").movingChannel = 0;
  w.regions.push(first, second);
  w.restoreProtocols(first, [oldProtocol]);
  w.useProtocolForJob(second, first.protocols[0]);
  for (const r of w.regions)
    w.restoreProtocols(r, structuredClone(r.protocols));
  w.restoreProtocolSharing(w.regions, true);
  assert.equal(first.protocols[0], second.protocols[0]);
  assert.equal(second.protocols[0].movingLevel, 1);
  assert.equal(second.targets.get("flat").movingLevel, null);
  w.updateProtocol(second, second.protocols[0].id, { movingLevel: 0 });
  assert.equal(first.targets.get("a").movingLevel, 0);
  assert.equal(second.targets.get("flat").movingLevel, 0);
  assert.equal(first.targets.get("a").movingChannel, 2);
  assert.equal(second.targets.get("flat").movingChannel, 0);
});

test("large matching notices use the actual crop, inherited fixed level and workstation setting", () => {
  const w = workspace(), r = section([["a", 0], ["b", 0]]);
  w.app.matchingWarningPixels = 16_000_000;
  for (const slide of w.app.slides.values())
    slide.levels = [[20000, 16000], [18000, 14400], [10000, 8000]];
  r.referenceBox = [0, 0, 4000, 4000];
  for (const target of r.targets.values()) {
    target.box = [400, 200, 5000, 4000];
    target.method = "spatiomic";
    target.referenceLevel = 0;
  }
  const a = r.targets.get("a"), b = r.targets.get("b");
  assert.match(w.matchingSizeNotice(r, "a"), /^Moving crop.*5,000 × 4,000.*20 MP.*You can run/);
  r.sequenceMode = "previous";
  b.movingLevel = null;
  assert.match(w.matchingSizeNotice(r, "b"), /^Previous round’s moving crop at L0/);
  a.movingLevel = 2;
  assert.equal(w.matchingSizeNotice(r, "b"), "");
  a.movingLevel = 0;
  a.method = "landmarks";
  assert.equal(w.matchingSizeNotice(r, "a"), "");
  w.app.matchingWarningPixels = 20_000_000;
  assert.equal(w.matchingSizeNotice(r, "b"), "");
  w.app.matchingWarningPixels = null;
  assert.equal(w.matchingSizeNotice(r, "b"), "");
});
