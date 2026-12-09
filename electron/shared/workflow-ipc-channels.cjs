"use strict";

// Wire names only. Main owns sender, payload and capability validation.
const WORKFLOW_COMMAND_CHANNEL = "auris-workflow:command";
const WORKFLOW_EVENT_CHANNEL = "auris-workflow:event";
const WORKFLOW_COMMANDS = Object.freeze([
  "list",
  "inspect",
  "validate",
  "start",
  "get_state",
  "cancel",
  "resume",
]);

module.exports = Object.freeze({ WORKFLOW_COMMAND_CHANNEL, WORKFLOW_EVENT_CHANNEL, WORKFLOW_COMMANDS });
