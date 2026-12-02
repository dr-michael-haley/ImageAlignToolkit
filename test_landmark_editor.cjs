"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const editor = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "web/landmark-editor.js"), "utf8"), editor);
const slide = { width: 120, height: 100 };
const original = Object.freeze([20, 30, 40, 50]);

test("crop drags anchor the opposite boundaries and use native pixel deltas", () => {
  const start = [19.75, 29.75], end = [29.8, 24.7];
  for (const [edge, expected] of [
    ["left", [30, 30, 30, 50]], ["right", [20, 30, 50, 50]],
    ["top", [20, 25, 40, 55]], ["bottom", [20, 30, 40, 45]],
    ["top-right", [20, 25, 50, 55]], ["bottom-left", [30, 30, 30, 45]],
  ]) {
    assert.deepEqual(Array.from(editor.resizedCrop(original, edge, start, end, slide)), expected, edge);
  }
});

test("dragging beyond the image or past the opposite corner keeps a valid crop", () => {
  for (const [edge, end, expected] of [
    ["top-left", [-500, -500], [0, 0, 60, 80]],
    ["bottom-right", [500, 500], [20, 30, 100, 70]],
    ["top-left", [500, 500], [59, 79, 1, 1]],
    ["bottom-right", [-500, -500], [20, 30, 1, 1]],
  ]) {
    assert.deepEqual(Array.from(editor.resizedCrop(original, edge, [0, 0], end, slide)), expected, edge);
  }
});
