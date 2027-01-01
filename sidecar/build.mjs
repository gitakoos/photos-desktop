/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

// Produces everything the shipped app needs to run the sidecar without Node,
// npm or the source tree being present on the user's machine.
//
// Output:
//   sidecar/build/server.mjs        the whole sidecar, bundled
//   sidecar/build/ortWorker.mjs     the thread the ONNX models run on, bundled
//   sidecar/build/hashWorker.mjs    the threads export review hashes files on, bundled
//   sidecar/build/node_modules/     sharp only (a native addon, cannot be inlined)
//   app/src-tauri/binaries/sidecar-<triple>.exe   a copy of node.exe
//   app/src-tauri/binaries/macos/sidecar-runtime  a copy of node, on macOS only
//
// Two settings serve the macOS universal build, which runs on one architecture and ships
// both: PFP_SIDECAR_ARCHES names the architectures whose native binaries are kept
// ("arm64,x64"; this Node's own when unset), and PFP_SIDECAR_RUNTIME the Node binary
// copied as the runtime (this Node's own when unset). With more than one architecture,
// sharp is copied from sidecar/node_modules, where each one's binaries must already be.
//
// Why ESM: openpgp's Node build calls `createRequire(import.meta.url)`, which a
// CJS bundle cannot satisfy. Emitting ESM keeps `import.meta` real.
//
// Why the banner: some transitive dependencies are CJS and call `require()` at
// run time. esbuild's ESM output stubs `require` to throw, but its shim defers
// to a `require` already in scope, so defining one here makes those calls work.
//
// Why the alias: `@protontech/crypto` imports `openpgp/lightweight`, a subpath
// that only exports a `browser` condition. Pointing it at the full `openpgp`
// selects the proper Node build, which is why the shipped app does not need the
// `--conditions=browser` crutch the dev spawn relies on.
//
// Why legalComments is none: only a handful of the bundled packages carry a
// banner comment at all, so keeping them would deliver a partial notice and read
// as if it were the whole one. The notices reach the user instead as
// THIRD-PARTY-NOTICES.txt in the install folder, built from every package's own
// declared licence, and build-setup.ps1 stages it beside app.exe.
import { build } from "esbuild";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "build");
const binDir = join(here, "..", "app", "src-tauri", "binaries");
const ARCHES = (process.env.PFP_SIDECAR_ARCHES || process.arch)
  .split(",")
  .map((a) => a.trim())
  .filter(Boolean);
const RUNTIME = process.env.PFP_SIDECAR_RUNTIME || process.execPath;

/**
 * The first release of each Node line whose Windows build sets the size of the struct it reads
 * the Windows version into before every outgoing TCP connection. Older ones leave it unset, and
 * now and then the leftover value lets the call write past the struct: the process then ends at
 * once with 0xC0000409 and no message. The sidecar opens such connections all the time. A line
 * not listed has no fixed release, except the ones after the last listed, which carry the fix.
 */
export const FIXED_WINDOWS_RUNTIMES = ["24.16.0", "26.1.0"];

/** Why a runtime of `version` (as `process.version` prints it) must not ship on `platform`, or null when it may. */
export function runtimeProblem(version, platform) {
  if (platform !== "win32") return null;
  const found = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  if (!found) return `cannot read the sidecar runtime's version from "${version}"`;
  const have = found.slice(1, 4).map(Number);
  const fixed = FIXED_WINDOWS_RUNTIMES.map((v) => v.split(".").map(Number));
  const lastMajor = fixed[fixed.length - 1][0];
  const fixedInLine = fixed.find(([major]) => major === have[0]);
  if (have[0] > lastMajor || (fixedInLine && !isOlder(have, fixedInLine))) return null;
  return (
    `node ${version} ends the sidecar with 0xC0000409 now and then on an outgoing connection; ` +
    `build with Node ${FIXED_WINDOWS_RUNTIMES.join(" or ")} or a later release of that line`
  );
}

function isOlder(a, b) {
  for (let k = 0; k < 3; k++) if (a[k] !== b[k]) return a[k] < b[k];
  return false;
}

/** The version of the runtime this build copies, which is not this Node's when PFP_SIDECAR_RUNTIME names another. */
function runtimeVersion() {
  if (RUNTIME === process.execPath) return process.version;
  return execFileSync(RUNTIME, ["-p", "process.version"], { encoding: "utf8" }).trim();
}

const banner = [
  "import { createRequire as __createRequire } from 'module';",
  "import { fileURLToPath as __fileURLToPath } from 'url';",
  "import { dirname as __pathDirname } from 'path';",
  "const require = __createRequire(import.meta.url);",
  "const __filename = __fileURLToPath(import.meta.url);",
  "const __dirname = __pathDirname(__filename);",
].join("\n");

async function main() {
  if (process.platform === "win32") {
    const problem = runtimeProblem(runtimeVersion(), process.platform);
    if (problem) throw new Error(problem);
  }

  await build({
    // Resolve imports, and the openpgp alias below, from the sidecar dir rather than the
    // process working directory, so the bundle builds the same whether it is invoked as
    // `npm run build` here or as `node sidecar/build.mjs` from the repo root, which is how
    // the Flatpak build runs it. Without this the alias resolves against the wrong tree
    // and openpgp is not found.
    absWorkingDir: here,
    entryPoints: [join(here, "server.ts")],
    outfile: join(outDir, "server.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    external: ["sharp", "onnxruntime-node"],
    alias: { "openpgp/lightweight": "openpgp" },
    banner: { js: banner },
    legalComments: "none",
    logLevel: "warning",
  });
  console.log("bundled  -> build/server.mjs");

  // The thread the ONNX models run on (proton/ortSession.ts starts it from beside server.mjs), on its
  // own: it loads only node's modules and the runtime.
  await build({
    absWorkingDir: here,
    entryPoints: [join(here, "proton", "ortWorker.ts")],
    outfile: join(outDir, "ortWorker.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    external: ["onnxruntime-node"],
    banner: { js: banner },
    legalComments: "none",
    logLevel: "warning",
  });
  console.log("bundled  -> build/ortWorker.mjs");

  // Export review hashes files on these threads, away from the sidecar's event loop.
  await build({
    absWorkingDir: here,
    entryPoints: [join(here, "proton", "hashWorker.ts")],
    outfile: join(outDir, "hashWorker.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    banner: { js: banner },
    legalComments: "none",
    logLevel: "warning",
  });
  console.log("bundled  -> build/hashWorker.mjs");

  // sharp is the one dependency that cannot be bundled, so stage just it, with
  // its own dependency tree, beside the bundle where Node will resolve it.
  // The exact version the sidecar itself is installed with, so the build ships what was
  // tested and listed in the notices, not whatever 0.35.x is newest on the day.
  const SHARP_VERSION = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).dependencies.sharp;
  writeFileSync(
    join(outDir, "package.json"),
    JSON.stringify({ name: "sidecar-dist", private: true, dependencies: { sharp: SHARP_VERSION } }, null, 2),
  );
  if (process.env.PFP_OFFLINE === "1" || ARCHES.length > 1) {
    // The Flatpak build runs without network, so sharp is copied out of the sidecar's own
    // installed dependencies instead of being installed a second time. A universal build
    // takes it from there too: an install here would fetch this machine's architecture only.
    stageSharpFromDeps();
  } else {
    // `shell: true` is required on Windows: since Node 20, spawning a `.cmd` such as
    // npm.cmd without a shell is refused.
    const npm = spawnSync("npm", ["install", "--omit=dev", "--silent"], {
      cwd: outDir,
      stdio: "inherit",
      shell: true,
    });
    if (npm.status !== 0) throw new Error("installing sharp beside the bundle failed");
  }
  stageOnnxRuntime();
  cleanResourceTree(join(outDir, "node_modules"));
  console.log("staged   -> build/node_modules (sharp, onnxruntime-node)");

  // The vocabulary the search tokenizer reads, beside the bundle where it looks for it.
  mkdirSync(join(outDir, "assets"), { recursive: true });
  copyFileSync(
    join(here, "proton", "assets", "bpe_simple_vocab_16e6.txt.gz"),
    join(outDir, "assets", "bpe_simple_vocab_16e6.txt.gz"),
  );
  console.log("staged   -> build/assets (search vocabulary)");

  // Tauri's externalBin looks for a target-triple suffix and strips it when it
  // copies the file next to the app executable.
  const triple = execFileSync("rustc", ["-vV"], { encoding: "utf8" })
    .split("\n")
    .find((line) => line.startsWith("host:"))
    .slice("host:".length)
    .trim();

  mkdirSync(binDir, { recursive: true });
  const target = join(binDir, `sidecar-${triple}${process.platform === "win32" ? ".exe" : ""}`);
  copyFileSync(RUNTIME, target);
  console.log(`runtime  -> binaries/sidecar-${triple} (${RUNTIME === process.execPath ? `node ${process.version}` : RUNTIME})`);

  // A macOS bundle keeps the runtime in Contents/Resources, where the host looks for it,
  // not in Contents/MacOS where Tauri puts an externalBin. tauri.macos.conf.json lists this
  // copy as a resource instead.
  if (process.platform === "darwin") {
    const macDir = join(binDir, "macos");
    mkdirSync(macDir, { recursive: true });
    copyFileSync(RUNTIME, join(macDir, "sidecar-runtime"));
    console.log("runtime  -> binaries/macos/sidecar-runtime");
  }
}

if (runAsScript()) await main();

/** Whether node was started on this file, rather than a test importing it for `runtimeProblem`. */
function runAsScript() {
  if (!process.argv[1]) return false;
  const canonical = (path) => {
    const real = realpathSync.native(path);
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return canonical(process.argv[1]) === canonical(fileURLToPath(import.meta.url));
}

/**
 * The ONNX runtime the search's text encoder runs on, copied from the installed packages with
 * only this platform's binaries: the package carries every platform's, and the GPU providers
 * too (DirectML on Windows, CUDA and TensorRT on Linux), which the CPU provider it runs on
 * never loads.
 */
function stageOnnxRuntime() {
  const deps = join(here, "node_modules");
  for (const name of ["onnxruntime-node", "onnxruntime-common"]) {
    if (!existsSync(join(deps, name, "package.json"))) {
      throw new Error(`${name} is not installed in sidecar/node_modules; run \`npm ci\` there first`);
    }
    const to = join(outDir, "node_modules", name);
    rmSync(to, { recursive: true, force: true });
    cpSync(join(deps, name), to, { recursive: true });
  }
  const bin = join(outDir, "node_modules", "onnxruntime-node", "bin");
  for (const napi of readdirSync(bin)) {
    for (const platform of readdirSync(join(bin, napi))) {
      if (platform !== process.platform) {
        rmSync(join(bin, napi, platform), { recursive: true, force: true });
        continue;
      }
      for (const arch of readdirSync(join(bin, napi, platform))) {
        if (!ARCHES.includes(arch)) rmSync(join(bin, napi, platform, arch), { recursive: true, force: true });
      }
    }
  }
  if (process.platform === "win32") {
    for (const napi of readdirSync(bin)) {
      const dir = join(bin, napi, "win32", process.arch);
      for (const file of ["DirectML.dll", "dxcompiler.dll", "dxil.dll"]) rmSync(join(dir, file), { force: true });
    }
  }
  if (process.platform === "linux") {
    for (const napi of readdirSync(bin)) {
      const dir = join(bin, napi, "linux", process.arch);
      for (const file of ["libonnxruntime_providers_cuda.so", "libonnxruntime_providers_tensorrt.so"]) {
        rmSync(join(dir, file), { force: true });
      }
    }
  }
  for (const arch of ARCHES) {
    const binding = join(bin, readdirSync(bin)[0], process.platform, arch, "onnxruntime_binding.node");
    if (!existsSync(binding)) throw new Error(`the ONNX runtime binding for ${process.platform} ${arch} is missing`);
  }
}

// sharp and everything it loads at run time: its dependencies, plus the optional ones
// actually installed, which are the platform's own native binaries. Each package keeps
// its place in the tree, since the native addon finds libvips by a relative path.
function stageSharpFromDeps() {
  const deps = join(here, "node_modules");
  if (!existsSync(join(deps, "sharp", "package.json"))) {
    throw new Error("sharp is not installed in sidecar/node_modules; run `npm ci` there first");
  }
  const found = new Set();
  const pending = [join(deps, "sharp")];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (found.has(dir)) continue;
    found.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      // An optional dependency built for another platform is simply not installed.
      const installed = findInstalled(dir, name);
      if (installed) pending.push(installed);
    }
  }
  for (const dir of found) {
    cpSync(dir, join(outDir, "node_modules", relative(deps, dir)), { recursive: true });
  }
  for (const arch of ARCHES) {
    const binding = `@img/sharp-${process.platform}-${arch}`;
    if (!existsSync(join(outDir, "node_modules", binding, "package.json"))) {
      throw new Error(`${binding} is not installed in sidecar/node_modules`);
    }
  }
}

// Node's own lookup order: the package's nested node_modules first, then each parent's.
function findInstalled(fromDir, name) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dir === here || dir === dirname(dir)) return null;
  }
}

// Drop npm's bin symlinks under the staged node_modules. They are CLI shims the app
// never runs, and Tauri bundles build/ as a resource: its walker follows a symlink
// and fails with "Not a directory" when it is a real one, which it is on Linux (on
// Windows they were .cmd shims and slipped through). Removing every symlink keeps the
// resource tree a plain file tree on every platform.
function cleanResourceTree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    // Symlinks (npm bin shims), the .bin dir, and npm's lock metadata are none of them
    // needed at runtime, and each has tripped Tauri's resource walker on Linux.
    if (entry.isSymbolicLink() || entry.name === ".bin" || entry.name === ".package-lock.json") {
      rmSync(p, { recursive: true, force: true });
    } else if (entry.isDirectory()) {
      cleanResourceTree(p);
    }
  }
}
