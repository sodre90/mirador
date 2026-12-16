# Releasing Mirador

A release is made with three goals, each when the one before has been checked. Write the notes into `dist/release-notes-x.y.z.md` first:

```bash
make release VERSION=x.y.z LINUX_HOST=user@host   # in a worktree of its own: names the release, runs every test, builds and checks every app, and leaves a draft on GitHub whose files are checked against dist/x.y.z
make publish VERSION=x.y.z                        # publishes the draft as the latest release; after an x.y.0, main names the next minor
make tap VERSION=x.y.z                            # pushes its Homebrew cask to the tap
```

## Branches and patches

An `x.y.0` release is made from `main` and starts the branch `release/x.y.x` at its commit. A patch, `x.y.1` and on, is made from that branch, so a fix goes out without what `main` gained since: commit it on `release/x.y.x`, forward-merge into every newer release branch and then `main` (keeping `main`'s version number), and run `make release VERSION=x.y.z` from the release branch.

Once an `x.y.0` is out, `make publish` names the next release, `x.(y+1).0`, on `main` (landed with `scripts/land.sh` and pushed), unless `main` names a newer one already, so running it again does no harm. From then on, forward-merging a patch's "Name this release x.y.z" conflicts on `shared/version.ts`: keep `main`'s side.

## How builds and patches run

- The *Windows release* workflow on GitHub's Windows runner starts at the gate for the release's commit, and after the gate the Linux and macOS builds run alongside waiting for Windows.
- Patch generation for Linux and Windows waits for the macOS build (which carries Electrobun's patching tools) and builds update files one platform at a time.
- A step that fails names the steps to go on from once it is fixed (`FROM=step`, or `FROM=step,step` with the failed step of each build).
- The Windows workflow's e2e survey runs a third of the suite on each of three runners at once, and going on from the `windows` step after a red run runs only its failed jobs again. `WINDOWS=no` makes a release without it and without `install.ps1`.
- Every app carries the Bun `.bun-version` names, the one the checks run on: a release build refuses any other, and the gate refuses to run on another.
- Build the Linux arm64 release installer on an x64 Linux machine too: in Docker on Apple Silicon, Electrobun's toolchain crashes (see [desktop/README.md](../desktop/README.md)).

## Individual targets

The release assets go to `dist/` (`make help` lists the goals):

```bash
make macos                               # the macOS app carrying Mirador, zipped (on a Mac)
make macos-signed                        # the same, signed with your Developer ID and notarized by Apple (see desktop/README.md)
make macos-staple                        # staples a notarization that timed out after submission
make linux                               # both Linux release installers, built and checked as above (on an x64 Linux machine)
make linux-remote LINUX_HOST=user@host   # from a Mac: make linux on that machine, with the installers and update files copied back
make update-files                        # what the apps fetch to update themselves, with patches from the last 5 releases (on a Mac, after the builds)
make checksums                           # install.sh and install.ps1 copied in with them, and the SHA-256 of all of it, for the release notes
make cask                                # the Homebrew cask for the getmirador/homebrew-tap tap, with the SHA-256 of the macOS zip and the Linux installers
```
