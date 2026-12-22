import esbuild from "esbuild";
import { createPluginBundlerPresets } from "@paperclipai/plugin-sdk/bundlers";

// The worker bundles the SDK, so the built folder runs without node_modules.
const presets = createPluginBundlerPresets();
await Promise.all([esbuild.build(presets.esbuild.worker), esbuild.build(presets.esbuild.manifest)]);
