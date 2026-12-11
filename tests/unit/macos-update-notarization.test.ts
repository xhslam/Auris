import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { sanitizeSigningEnv } = require("../../scripts/build-desktop-release.cjs") as {
  sanitizeSigningEnv: (env: Record<string, string>, options: { platform: string }) => { extraArgs: string[] };
};
const mac = { platform: "darwin" };
describe("optional notarized updater package", () => {
  it("keeps the existing ad-hoc path by default", () => {
    expect(sanitizeSigningEnv({}, mac).extraArgs).toEqual(["--config.mac.identity=-", "--config.forceCodeSigning=false"]);
  });
  it("fails closed without developer identity or all Apple credentials", () => {
    const MAC_NOTARIZATION_MODE = "required";
    expect(() => sanitizeSigningEnv({ MAC_NOTARIZATION_MODE }, mac)).toThrow("Developer ID");
    expect(() => sanitizeSigningEnv({ MAC_NOTARIZATION_MODE, MAC_SIGNING_MODE: "developer-id", MAC_CSC_LINK: "test-cert", MAC_CSC_KEY_PASSWORD: "test" }, mac)).toThrow("APPLE_ID");
  });
  it("enables hardened runtime and notarization for the opt-in Developer ID build", () => {
    expect(sanitizeSigningEnv({
      MAC_NOTARIZATION_MODE: "required", MAC_SIGNING_MODE: "developer-id",
      MAC_CSC_LINK: "test-cert", MAC_CSC_KEY_PASSWORD: "test",
      APPLE_ID: "example@example.invalid", APPLE_APP_SPECIFIC_PASSWORD: "fake", APPLE_TEAM_ID: "fake",
    }, mac).extraArgs).toEqual(["--config.forceCodeSigning=true", "--config.mac.hardenedRuntime=true", "--config.mac.notarize=true"]);
  });
});
