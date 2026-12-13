# Packaging the phone core

`ligus-mobile` is the core both phone apps link: the Android app takes an
AAR, the iOS app an XCFramework. Neither app builds Rust. Each pins a
version of the core and the SHA-256 of every file it downloads, and refuses
a file whose hash differs.

What exists today:

- `scripts/package.sh` builds the Android AAR (`--android`: arm64-v8a and
  x86_64 through cargo-ndk, plus the Kotlin bindings) and the host libraries
  for JVM tests (`--host`, as `ligus-mobile-V-jvm-testkit-<platform>.zip`,
  which also holds the test-only library). Archives have sorted entries,
  fixed timestamps and stored (uncompressed) entries, so the same inputs
  give the same bytes whatever zlib the runner has, and each file gets a
  `.sha256` next to it.
- `scripts/check-no-testkit.sh` fails if a file carries test-only code;
  `mobile-core.yml` runs it on the AAR and the production host libraries.
- `.github/workflows/mobile-core.yml` runs the core's tests and
  `package.sh` on pull requests and pushes that touch the core, and keeps
  the files as workflow artifacts for 14 days. It publishes nothing.
- `ci.yml` builds and tests the crate with the rest of the workspace
  (`crates/**` is in its paths; the crate is a workspace member).

What is still to build is the job that publishes the files the apps pin.
This page describes it.

## The release job

One job in the release workflow, after the desktop and CLI builds pass, on
the same commit and version as the release. It is never run from a laptop,
and it doesn't publish a release on its own: it attaches files to the draft
that `cut-release.yml` creates, so the release is published (and promoted)
the usual way.

### Inputs

- The release commit and its version (`X.Y.Z`, the workspace version: the
  `core_version()` the library reports).
- Toolchains pinned in the workflow: the Rust version from
  `rust-toolchain`/`rust-version`, the NDK version, the cargo-ndk version,
  and the Xcode version on the macOS runner. A change to any of them is a
  reviewed change to the workflow, since it changes the bytes.

### Steps

1. **Tests.** `cargo test --locked -p ligus-mobile --features testkit`, and
   the golden vectors (`tests/golden.rs`, the corpora under
   `crates/ligus-core/tests/golden/`).
2. **Android (Linux runner).**
   `package.sh --out dist --android --version X.Y.Z` writes
   `ligus-mobile-X.Y.Z.aar` with `jniLibs/{arm64-v8a,x86_64}` and the
   Kotlin bindings (package `ai.ligus.mobile.ffi`).
3. **Apple (macOS runner).** A new `--apple` mode of `package.sh`:
   - build the static library for `aarch64-apple-ios`,
     `aarch64-apple-ios-sim` and `x86_64-apple-ios` (release profile,
     `--locked`);
   - generate the Swift bindings with the same `uniffi-bindgen` binary
     (`--language swift`; module `LigusMobileFFI`), so Kotlin and Swift come
     from one UniFFI version;
   - `lipo` the two simulator slices, then
     `xcodebuild -create-xcframework` with the device library, the
     simulator library and the generated headers and modulemap;
   - zip it deterministically (sorted entries, fixed timestamps, no extended
     attributes: `ditto --norsrc --noextattr`, or the same Python zip
     `package.sh` already uses) as `LigusMobile-X.Y.Z.xcframework.zip`,
     plus the Swift sources as `LigusMobile-X.Y.Z-swift.zip`.
   - Write `swift package compute-checksum` of the XCFramework zip next to
     the `.sha256`: SwiftPM's `binaryTarget(url:checksum:)` pins that value.
4. **Testkit stays out.** The `testkit` feature (a software passkey, the
   loopback tunnel host) is built only into the separate host library for
   JVM and simulator tests, and those archives carry `-testkit` in their
   names (`ligus-mobile-X.Y.Z-jvm-testkit-<platform>.zip`).
   `scripts/check-no-testkit.sh` fails the job if any testkit name
   (`ligus_mobile_testkit`, `SoftPasskey`, `LoopbackHost`, ...) appears in
   the AAR or the XCFramework; `mobile-core.yml` already runs it on the AAR.
5. **Reproducibility check.** A second runner of each kind rebuilds the
   same files from the same commit; the job fails unless the SHA-256 of each
   file matches. That's what lets an app owner check a pin without trusting
   the CI run that made it. Both runners use the same pinned image and
   toolchain (`build-info.properties` records `rustc --version`, so a patch
   level difference changes the bytes), and the archives are stored, not
   deflated, so the runner's zlib build doesn't matter.
6. **Checksums and provenance.** One `SHA256SUMS` over every file, and a
   build provenance attestation (`actions/attest-build-provenance`) per
   file, so `gh attestation verify` ties each file to this repository, the
   workflow and the commit.
7. **Attach to the draft release** created by `cut-release.yml`: the AAR,
   the XCFramework and Swift zips, the JVM and simulator test archives,
   `SHA256SUMS` and the `.sha256` files. `promote-release.yml` then checks
   that they are present, like the other assets, before the release is made
   Latest.

### Outputs and how the apps pin them

| File | Consumer | Pinned as |
|---|---|---|
| `ligus-mobile-X.Y.Z.aar` | Android app (Gradle) | version + SHA-256 in `gradle/verification-metadata.xml`, downloaded by a Gradle task from the release URL |
| `ligus-mobile-X.Y.Z-jvm-testkit-<platform>.zip` | Android JVM tests only (holds the testkit) | version + SHA-256 |
| `LigusMobile-X.Y.Z.xcframework.zip` | iOS app (private repository) | SwiftPM `binaryTarget(url:checksum:)` |
| `LigusMobile-X.Y.Z-swift.zip` | iOS app | SHA-256, vendored in its repository |

Moving an app to a new core is a pull request in that app that changes the
version and the hashes together, and runs that app's parity tests against
the new core.

## Between releases

The Android app may need a core before the next ligus release. Then the same
job runs by hand (`workflow_dispatch`) with a prerelease version
(`X.Y.Z-dev.N`) and attaches the files to a prerelease named
`mobile-core-vX.Y.Z-dev.N`, never to a ligus release, and never marked
Latest. Only a repository admin runs it, as with `cut-release.yml`.

## Not in this job

- Publishing to Maven Central, CocoaPods or a Swift package registry: the
  apps download from GitHub releases and pin hashes.
- Signing the libraries: the apps sign their own builds; the hash pin and
  the provenance attestation cover the download.
