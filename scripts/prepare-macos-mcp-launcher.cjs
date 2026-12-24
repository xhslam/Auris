const fs = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

module.exports = async function prepareMacMcpLauncher(context) {
  if (context.electronPlatformName !== "darwin") return;
  const bundle = context.packager.appInfo.productFilename + ".app";
  const launcher = path.join(context.appOutDir, bundle, "Contents", "Resources", "auris-notes-mcp");
  const helper = path.join(context.appOutDir, bundle, "Contents", "Frameworks", "Auris Helper.app", "Contents");
  await fs.access(path.join(helper, "MacOS", "Auris Helper"), require("node:fs").constants.X_OK);
  const agent = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :LSUIElement", path.join(helper, "Info.plist")], { encoding: "utf8" }).trim();
  if (agent !== "true") throw new Error("Auris MCP helper must be an LSUIElement background agent");
  await fs.chmod(launcher, 0o755);
};
