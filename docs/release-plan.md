# Release plan: one link that downloads the Windows installer

Status: scope only, not built. README TODO item 2.

## What exists

- electron-builder `nsis` target, one-click per-user install, artifact
  `Captain-Bing-Bong-Setup-${version}.exe`.
- `publish` to GitHub Releases (`Brennnannn/Captain-Bing-Bong`), plus
  `pnpm release` (publish) and `pnpm dist` (build only).
- `electron-updater` checks GitHub Releases in packaged builds (launch + every
  6 h) and installs on quit. It reads `latest.yml` from the newest release.
- `pnpm sandbox-test` installs the built `.exe` in Windows Sandbox and
  checks the first-run model download.
- No `.github/` workflow. No releases yet.

## Steps

**1. Build and publish: GitHub Actions on a version tag (recommended).**
A local `pnpm release` with a `GH_TOKEN` works today, but needs a personal
token on the machine and builds from whatever is in the working tree. A
workflow on `windows-latest`, triggered by `v*` tags, sets up pnpm
(`pnpm/action-setup`, which reads `packageManager`), runs
`pnpm install --frozen-lockfile` and `pnpm exec electron-builder --win --publish always` with the built-in
`GITHUB_TOKEN` (`permissions: contents: write`). Same result, no token to
manage, and every release is built from a clean, tagged commit. About 15
lines of YAML. *~1 h including a test tag.*

**2. Version bumping.** `npm version patch` (or `minor`) bumps
`package.json`, commits, and tags `v0.1.1`; `git push --follow-tags` starts
the workflow. electron-builder names the release after the tag, so the tag
and `package.json` must agree, which `npm version` guarantees. (Use npm for
this one command: it needs no install and works in a pnpm project; pnpm 12's
`pnpm version` does something different.) *No extra work.*

**3. The stable link.** Two options:

- `https://github.com/Brennnannn/Captain-Bing-Bong/releases/latest`: a page
  that always shows the newest release; people click the `.exe` there. Works
  with no changes.
- `https://github.com/Brennnannn/Captain-Bing-Bong/releases/latest/download/Captain-Bing-Bong-Setup.exe`:
  starts the download directly. Needs a version-free `artifactName`
  (`Captain-Bing-Bong-Setup.${ext}`), since the URL can't contain the version.

The direct link is the one-URL experience the TODO asks for. Auto-update is
unaffected: `latest.yml` still carries the version, and it names the file
inside that version's release, so the updater fetches
`/releases/download/v0.1.1/Captain-Bing-Bong-Setup.exe` with its hash. The
only cost is that a downloaded file no longer shows its version in its name.
Recommend the direct link; update the README install step to use it. *~15 min.*

**4. Code signing.** Unsigned installers get "Windows protected your PC"
(More info → Run anyway); the README already says so. Options:

- Stay unsigned. Free; fine for a personal project and friends.
- Azure Trusted Signing: about $10/month, identity check required, signs in
  CI through electron-builder's `azureSignOptions`. SmartScreen reputation
  still builds up over downloads rather than appearing at once.
- OV/EV certificate from a CA: roughly $200–600/year, key on a hardware token
  or cloud HSM, which makes CI signing awkward. EV no longer skips
  SmartScreen warnings.

Recommend unsigned for now; revisit if the warning puts people off.
*Unsigned: 0. Trusted Signing: ~half a day plus identity-check wait.*

**5. Size and the model download.** The app unpacks to ~405 MB (mostly
Electron and sherpa-onnx); the compressed installer should be well under
GitHub's 2 GB asset limit (measure with `pnpm dist`). The 680 MB speech
model is not bundled: the app downloads it from Hugging Face on first run,
which keeps the installer and every update small. Risk: if the Hugging Face
files move, new installs break until a release points elsewhere. Leave as is;
mirroring the files as release assets is a fallback, not needed now. *No work;
note the size in the README.*

**6. Test the installer.** Before announcing a release, download the `.exe`
through the stable link and run `pnpm sandbox-test` against it (install,
first-run download, tray appears). Test an update once: install v0.1.1, tag
v0.1.2, and confirm the app updates on quit. *~1 h the first time (the model
download dominates), ~20 min after.*

**Total:** about half a day unsigned, including the first real release.

## Decisions for you

1. **Workflow or local?** GitHub Actions on version tags (recommended), or
   `pnpm release` from your machine with a `GH_TOKEN`.
2. **Which link?** Direct download with a version-free file name
   (recommended), or the `/releases/latest` page with versioned names.
3. **Signing?** Stay unsigned (recommended for now), or Azure Trusted Signing
   at ~$10/month.
4. **First version number:** ship as `v0.1.0`, or bump first?
