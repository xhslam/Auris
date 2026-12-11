#!/usr/bin/env node
"use strict";

const { readFileSync } = require("node:fs");

function extractReleaseNotes(markdown, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected release version X.Y.Z");
  const lines = markdown.split(/\r?\n/);
  const sections = [];
  let current = null;
  let fence = null;
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker && !fence) fence = marker[1];
    else if (marker && fence && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
      fence = null;
      current?.push(line);
      continue;
    }
    if (!fence && /^ {0,3}##(?:\s|$)/.test(line)) {
      const isVersion = /^ {0,3}##\s+(?:\[[^\]]+\]|\S+)/.exec(line);
      const token = isVersion?.[0].trim().slice(2).trim().replace(/^\[|\]$/g, "");
      current = token === version ? [] : null;
      if (current) sections.push(current);
      continue;
    }
    current?.push(line);
  }
  const notes = sections[0]?.join("\n").trim();
  if (sections.length !== 1 || !notes || !notes.split("\n").some((line) => /^\s*[-*]\s+\S/.test(line))) {
    throw new Error(`CHANGELOG.md must contain one non-empty release section with bullet notes for ${version}`);
  }
  return notes;
}

module.exports = { extractReleaseNotes };
if (require.main === module) {
  try {
    process.stdout.write(extractReleaseNotes(readFileSync("CHANGELOG.md", "utf8"), process.argv[2] ?? "") + "\n");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
