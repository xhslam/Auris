const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function prepareMacMcpLauncher(context) {
  if (context.electronPlatformName !== "darwin") return;
  const bundle = context.packager.appInfo.productFilename + ".app";
  const launcher = path.join(context.appOutDir, bundle, "Contents", "Resources", "auris-notes-mcp");
  await fs.chmod(launcher, 0o755);
};
