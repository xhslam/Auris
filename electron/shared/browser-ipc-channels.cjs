"use strict";

// Wire names only. Main owns sender, payload and capability validation.
const BROWSER_COMMAND_CHANNEL = "auris-browser:command";
const BROWSER_SNAPSHOT_CHANNEL = "auris-browser:snapshot";
const BROWSER_CHROME_COMMANDS = Object.freeze([
  "getSnapshot",
  "createWindow",
  "focusWindow",
  "closeWindow",
  "createTabInWindow",
  "createTab",
  "closeTab",
  "activateTab",
  "navigate",
  "goBack",
  "goForward",
  "reload",
  "stop",
  "bookmark",
  "removeBookmark",
  "find",
  "setZoom",
  "resolveApproval",
  "setChromeTheme",
  "setSideInset",
  "setViewport",
  "subscribe",
  "unsubscribe",
]);

module.exports = Object.freeze({ BROWSER_COMMAND_CHANNEL, BROWSER_SNAPSHOT_CHANNEL, BROWSER_CHROME_COMMANDS });
