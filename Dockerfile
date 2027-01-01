# TWO Mantle images from one file:
#
#   --target server → mantle-server: every backend service — API/web host,
#     DBOS runner, the workers, one-shot migrate — same image, different
#     compose `command:` per service (docker-compose.yml).
#   --target parser → mantle-parser: the parser service (server/parser), the
#     one container that reads every untrusted file: the workspace's readers
#     (Bun), the CAD tier (Python: ezdxf, ezdwf, ezdwg, ezdgn, matplotlib) and
#     ffmpeg. It replaced Apache Tika and the media
#     sidecar (2026-10). The CAD venv also holds OpenCV, for the PDF picture reader (cad/pdf_eye.py),
#     and pdfplumber and pypdfium2, with qpdf and Tesseract beside it, for large PDFs (pdf-split.ts).
#   (the owner-UI / client image moved to the mantle-client repo at the split)
#
# Build:  docker build --target server -t <ns>/mantle-server:<tag> .
#         docker build --target parser -t <ns>/mantle-parser:<tag> .
# One MANTLE_IMAGE_TAG drives both composes — releases are lockstep.
#
# Note: server/mcp is intentionally NOT run here. The MCP server is stdio-only
# (StdioServerTransport) — a detached daemon would hit EOF on stdin and
# crash-loop. It runs as a subprocess of whatever launches it (Claude Desktop)
# until the HTTP transport lands. See docs/architecture.md §16.
#
# We keep dev deps in the image: one frozen install of the whole workspace
# is simpler than a second production install. Every service runs its
# TypeScript on Bun, and neither run image has Node (scripts/drop-node.sh).
# At personal scale the image-size cost is fine; the operational simplicity
# is worth more.

# The DGN reader's source: our ezdgn fork (crossworks-engineering) at this
# commit, upstream main 08d1092 plus one fix offered upstream
# (monozukuri-ai/ezdgn#19). The ezdgn-build stage says what it is, and the
# way back to upstream. A new commit moves this line and that stage's
# checksum; the parser image carries it as the label `mantle.ezdgn.commit`.
ARG EZDGN_COMMIT=d7be00989dbbcd76aecf77e5416b7fe2320cbea3
# The DWG reader's source: upstream ezdwg (monozukuri-ai) main at this commit
# (the ezdwg-build stage says what it is, and the way to an official
# release), carried on the parser image as the label `mantle.ezdwg.commit`.
ARG EZDWG_COMMIT=1e66f0d853a785e9f984a6385a72b5bb16d96842
# ezdxf's source: our ezdxf fork at this commit (the ezdxf-build stage says
# what it is, and the way back to an official release), carried on the parser
# image as the label `mantle.ezdxf.commit`. CI's CAD tests read this line.
ARG EZDXF_COMMIT=8eba1d30925ce19766bc658370710c626cb185c3

# ── 0. bun-binary: Bun, which installs the packages and runs the services ──
# One zip per platform, each pinned by its checksum; amd64 takes the baseline
# build, because the plain one needs AVX2 and stops with SIGILL on a VM that
# hides it. The version is .bun-version's (eslint-rules/bun-version.test.ts).
FROM node:26-slim AS bun-binary
ARG TARGETARCH
ADD --checksum=sha256:95e57eecbe15d4570b0353bad0e9eee33656c8a4e533aee867781adbe2da701d \
    https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64-baseline.zip \
    /tmp/bun-amd64.zip
ADD --checksum=sha256:24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159 \
    https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-aarch64.zip \
    /tmp/bun-arm64.zip
RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && unzip -j "/tmp/bun-${TARGETARCH}.zip" '*/bun' -d /usr/local/bin \
    && chmod 755 /usr/local/bin/bun

# ── 1. modules: the workspace's installed dependencies (no source yet) ──────
# Bun installs. Node runs the build only: the packages' own install scripts
# here and the web build in the server stage. Each run image deletes it before
# it is done.
# Node 26 — the current line, adopted 2026-07-25 for the V8 14.6 performance
# work. It is NOT yet LTS: 26 is an even-numbered line and promotes to Active
# LTS around Oct 2026, at which point this pin simply becomes the LTS pin. Until
# then we ride "current", so watch the release notes on minor bumps.
FROM node:26-slim AS modules
WORKDIR /app
COPY --from=bun-binary /usr/local/bin/bun /usr/local/bin/bun

# Copy manifests first so the install layer is cached when only source changes.
# This list MUST contain every workspace package.json (server/* + packages/*) or
# `bun install --frozen-lockfile` below fails ("listed in bun.lock but not on
# disk"), or leaves out a package nothing here depends on. `bun run arch:check`
# fails when it differs from the workspace (scripts/arch-scoreboard.ts,
# dockerfileManifestProblems), so a new package is added here in the same
# change.
COPY bun.lock bunfig.toml package.json ./
# package.json's `patchedDependencies` are resolved DURING install, so
# every patch file must already be in the context. A missing one is a hard
# ENOENT that fails all four arch builds identically, and it fails here — in the
# cached manifest layer — where the cause is furthest from the symptom. Adding a
# patch means adding nothing here (the whole dir is copied), but removing this
# line breaks every build that has one.
COPY patches patches
COPY server/api/package.json server/api/package.json
COPY server/gateway/package.json server/gateway/package.json
COPY server/mcp/package.json server/mcp/package.json
COPY server/parser/package.json server/parser/package.json
COPY server/sandboxd/package.json server/sandboxd/package.json
COPY server/sync/package.json server/sync/package.json
COPY server/web/package.json server/web/package.json
COPY packages/api-keys/package.json packages/api-keys/package.json
COPY packages/app-build/package.json packages/app-build/package.json
COPY packages/client-types/package.json packages/client-types/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/content/package.json packages/content/package.json
COPY packages/content-core/package.json packages/content-core/package.json
COPY packages/crypto/package.json packages/crypto/package.json
COPY packages/documents/package.json packages/documents/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/decisions/package.json packages/decisions/package.json
COPY packages/diagram-templates/package.json packages/diagram-templates/package.json
COPY packages/email/package.json packages/email/package.json
COPY packages/embeddings/package.json packages/embeddings/package.json
COPY packages/files/package.json packages/files/package.json
COPY packages/mcp-core/package.json packages/mcp-core/package.json
COPY packages/rules/package.json packages/rules/package.json
COPY packages/runs/package.json packages/runs/package.json
COPY packages/runtime/package.json packages/runtime/package.json
COPY packages/search/package.json packages/search/package.json
COPY packages/share-ui/package.json packages/share-ui/package.json
COPY packages/std/package.json packages/std/package.json
COPY packages/storage/package.json packages/storage/package.json
COPY packages/tabledb/package.json packages/tabledb/package.json
COPY packages/telegram/package.json packages/telegram/package.json
COPY packages/tools/package.json packages/tools/package.json
COPY packages/tracing/package.json packages/tracing/package.json
COPY packages/turn-stream/package.json packages/turn-stream/package.json
COPY packages/voice/package.json packages/voice/package.json
COPY packages/voice-client/package.json packages/voice-client/package.json

# Install the build toolchain (python3 / build-essential, needed to COMPILE
# native modules) and the workspace — then PURGE the toolchain in the
# SAME layer so its ~340MB doesn't ship in the image. The compiled `.node`
# artifacts stay in node_modules; only the compiler is removed. ca-certificates
# is kept (runtime HTTPS). Caches are cleaned to keep the layer lean.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 build-essential ca-certificates \
    # ELECTRON_SKIP_BINARY_DOWNLOAD is vestigial: it existed because
    # client/desktop was a workspace member and dragged electron's ~100MB
    # binary into this image. The desktop app moved to the mantle-client repo on
    # 2026-08-13 and this workspace is server/* + packages/* only, so nothing
    # depends on electron any more. Kept as a cheap guard in case a transitive
    # dep ever reintroduces it.
    && ELECTRON_SKIP_BINARY_DOWNLOAD=1 bun install --frozen-lockfile \
    && apt-get purge -y python3 build-essential && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/* /root/.npm /root/.bun /root/.cache

# ── 1a. deps: the installed workspace plus its source (the server image's base)
FROM modules AS deps
COPY . .

# ── 1a⅞. ezdwg-build: the DWG reader's wheel, from upstream main ───────────
# THE ONE PLACE OF THE DWG READER'S SOURCE. This is upstream ezdwg
# (github.com/monozukuri-ai/ezdwg, MIT, clean room, Rust core), branch main,
# at this commit: release 0.22.0 plus the commits after it. It holds all of
# our reader fixes (attributes, R2004 class names, WIPEOUT, MULTILEADER, the
# proxy graphic of an entity: pull request 9; the R2004 and R2007 object maps
# read handle deltas of up to 64 bits: pull request 16). The wheel calls
# itself ezdwg 0.22.0; the commit (EZDWG_COMMIT, at the top of this file) is
# on the parser image as the label `mantle.ezdwg.commit`. The archive is
# pinned by the full commit id and its checksum. Built here, in maturin's
# official image (Rust toolchain plus manylinux Pythons for amd64 and arm64),
# because the parser stage has no compiler. The commits after 0.22.0 also
# fix hatches: R2007+ pattern names, and clockwise arc and ellipse edges
# drawn on the right side. The way to an official release, once one holds
# this commit: pin its wheel in the /opt/cad pip install (PyPI has amd64 and
# arm64 wheels), and remove this stage, its COPY in parser-base,
# EZDWG_COMMIT and the label. No Python
# change: dwg_read.py's one check (`reads_dwg`) refuses every DWG on an ezdwg
# without the full reader, and the parser's health says `ezdwg_reader
# missing`.
# maturin v1.16.0, pinned by its multi-arch index digest (amd64 and arm64):
# a moved tag cannot change the build.
FROM ghcr.io/pyo3/maturin@sha256:50bf2ff99eeff7b09332bad9baf4a5e925e2502304ae2f88f48ce8c06fd9957c AS ezdwg-build
ARG EZDWG_COMMIT
ADD --checksum=sha256:8ccc0d9393808fc34cdfdb3df24a7f0c6ae9c5583b50016df60ad7bcaae2e830 \
  https://github.com/monozukuri-ai/ezdwg/archive/${EZDWG_COMMIT}.tar.gz /tmp/ezdwg-src.tar.gz
RUN mkdir /tmp/ezdwg \
  && tar -xzf /tmp/ezdwg-src.tar.gz -C /tmp/ezdwg --strip-components=1
WORKDIR /tmp/ezdwg
# The wheel is abi3 (pyo3 abi3-py310), so the interpreter only drives the
# build; the parser stage's Python (cad-python's) installs it as it is.
# --locked: the crates are the ones in upstream's Cargo.lock.
RUN maturin build --release --locked --interpreter python3.15 --out /wheels

# ── 1a⅚. ezdgn-build: the DGN reader's wheel, from our fork (upstream + 1 fix)
# THE ONE PLACE OF THE DGN READER'S SOURCE. This is upstream ezdgn
# (github.com/monozukuri-ai/ezdgn, MIT, clean room, Rust core), main at
# 08d1092, plus one fix on our fork (below): 0.3.2 plus the V8 data reader
# (item data, tags, shared cell definitions: pull requests 6 and 12) and
# upstream's other V8 work since (packed geometry, mesh paths, level groups,
# shared row strings). It is not
# released yet. The wheel still calls itself ezdgn 0.3.2; the commit
# (EZDGN_COMMIT, at the top of this file) is on the parser image as the label
# `mantle.ezdgn.commit`. The archive is pinned by the full commit id and its
# checksum, like the ezdwg source. The way to an official release, once one
# holds the data reader: remove this stage, its COPY in parser-base,
# EZDGN_COMMIT and the label, and pin it in the /opt/cad pip install
# ("ezdgn==<version>", --only-binary ezdgn). No Python change: dgn_read.py's
# one check (`reads_data`) finds what the installed ezdgn reads.
# maturin v1.16.0, pinned by its multi-arch index digest (amd64 and arm64):
# a moved tag cannot change the build.
FROM ghcr.io/pyo3/maturin@sha256:50bf2ff99eeff7b09332bad9baf4a5e925e2502304ae2f88f48ce8c06fd9957c AS ezdgn-build
ARG EZDGN_COMMIT
# Our fork's branch fix/v8-model-description-length: upstream main 08d1092
# plus one fix (a V8 model index description length is a u16, not a u32; a
# file with a nonzero field after it failed to open). Once upstream merges
# monozukuri-ai/ezdgn#19, go back to upstream main at that merge.
ADD --checksum=sha256:6d613ab79920d8ca693a3914cec53ae70eec5049d28f05e9f7184781848b7769 \
  https://github.com/crossworks-engineering/ezdgn/archive/${EZDGN_COMMIT}.tar.gz /tmp/ezdgn-src.tar.gz
RUN mkdir /tmp/ezdgn \
  && tar -xzf /tmp/ezdgn-src.tar.gz -C /tmp/ezdgn --strip-components=1
WORKDIR /tmp/ezdgn
# abi3 (pyo3 abi3-py310), as ezdwg: the interpreter only drives the build.
# --locked: the crates are the ones in upstream's Cargo.lock.
RUN maturin build --release --locked --interpreter python3.15 --out /wheels

# ── 1a⅞. cad-python: the CAD tier's Python ─────────────────────────────────
# THE ONE PLACE OF THE CAD TIER'S PYTHON VERSION. Python 3.15.3, a build of
# the python-build-standalone project (the builds that uv installs), release
# 20261215: one archive per platform, each pinned by its checksum, like Bun
# above. Debian 13's own python3 is 3.13. It is unpacked to /opt/python;
# ezdxf-build compiles ezdxf's C extensions with it, and parser-base copies
# the folder. The build holds its own OpenSSL, SQLite, libffi and libmpdec
# and needs only glibc, so it does not depend on the base image's Debian
# release. Why not the official `python` image: measured on 2027-01-01, its
# interpreter ran plain Python about 30% slower than Debian's own python3
# and than this build (loops, pdfplumber), and it has no compiled standard
# library files, so on the read-only root each process compiled them again
# (about 250 ms a start). The steps, in order:
#   - Tcl/Tk with tkinter and IDLE, and the `_dbm` module, leave: no code
#     here uses them, and `_dbm` holds Berkeley DB (Sleepycat license);
#   - compileall writes the standard library's compiled files, for the
#     read-only root;
#   - the import line fails the build when a module of the build is missing.
# A new Python moves the two ADD blocks (URL and checksum, from the
# release's SHA256SUMS), each `python3.15` in this file, and the license
# texts (scripts/license-texts/python*.txt, docs/parser.md). Dependabot does
# not read these lines.
FROM node:26-slim AS cad-python
ARG TARGETARCH
ADD --checksum=sha256:8b24d2ebd7326059c68fabc9101526523421fc54b3a56e89e77b113111677da5 \
    https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.15.3%2B20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz \
    /tmp/python-amd64.tar.gz
ADD --checksum=sha256:f3cc37a6c2bc9e6e7b1dbae6c4b831a9c40721e06030b8421d0dc1669057e46d \
    https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.15.3%2B20261215-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz \
    /tmp/python-arm64.tar.gz
RUN mkdir /opt/python \
    && tar -xzf "/tmp/python-${TARGETARCH}.tar.gz" -C /opt/python --strip-components=1 \
    && cd /opt/python/lib \
    && rm -rf libtcl* tcl* tk* itcl* thread* \
       python3.15/tkinter python3.15/idlelib python3.15/turtledemo \
       python3.15/lib-dynload/_tkinter.* python3.15/lib-dynload/_dbm.* \
    && /opt/python/bin/python3.15 -m compileall -q /opt/python/lib/python3.15 \
    && /opt/python/bin/python3.15 -c "import ssl, sqlite3, zlib, bz2, lzma, _ctypes, _decimal, venv, ensurepip"

# ── 1a¾. ezdxf-build: ezdxf's wheel, from our fork ─────────────────────────
# THE ONE PLACE OF EZDXF'S SOURCE. This is our fork of ezdxf (MIT), branch
# mantle/1.4.5-reproducible-hatch, at this commit: the release 1.4.5 plus one
# change, offered upstream and not yet released there. 1.4.5 moved a hatch
# pattern's origin by a small jiggle taken from `random`, so a drawing with a
# patterned hatch drew other numbers (SVG) and other pixels (model.png) in
# each process; the fork takes the jiggle from two fixed numbers. The wheel
# still calls itself ezdxf 1.4.5; the commit (EZDXF_COMMIT, at the top of this
# file) is on the parser image as the label `mantle.ezdxf.commit`. The archive
# is pinned by the full commit id and its checksum. Built here because ezdxf's
# C extensions are built for one Python: this stage is the cad-python stage,
# so its Python (with its headers) is the one that installs the wheel.
# That Python names clang as its compiler; CC and CXX name Debian's gcc.
# Cython and setuptools are the newest (server/parser/requirements.txt).
# The extensions are optional in ezdxf's setup.py (a failed compile gives a
# pure Python wheel with no error), so parser-base checks that they load. The
# way back to an official release, once it holds the change: remove this
# stage, its COPY in parser-base, EZDXF_COMMIT and the label, and pin it in
# the /opt/cad pip install ("ezdxf==<version>"). No Python change.
FROM cad-python AS ezdxf-build
ARG EZDXF_COMMIT
ADD --checksum=sha256:e9d31431ca5c532494045114a720d768c612ac803fce743e0e1fb2a70021d735 \
  https://github.com/crossworks-engineering/ezdxf/archive/${EZDXF_COMMIT}.tar.gz /tmp/ezdxf-src.tar.gz
COPY server/parser/requirements.txt /tmp/parser-requirements.txt
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /tmp/ezdxf \
    && tar -xzf /tmp/ezdxf-src.tar.gz -C /tmp/ezdxf --strip-components=1 \
    && /opt/python/bin/python3.15 -m venv /tmp/build \
    && /tmp/build/bin/pip install --no-cache-dir -c /tmp/parser-requirements.txt setuptools wheel cython \
    && CC=gcc CXX=g++ /tmp/build/bin/pip wheel --no-cache-dir --no-deps --no-build-isolation --wheel-dir /wheels /tmp/ezdxf

# ── 1a⅝. mpxj-build: the Project reader, MPXJ as a native program ─────────
# THE ONE PLACE OF THE PROJECT READER. Microsoft Project's .mpp and .mpt are
# an undocumented binary; MPXJ (LGPL-2.1-or-later, Java) is the one reader of
# them. Built here with GraalVM as a native program, mpp-to-mspdi
# (server/parser/mpp/MppToMspdi.java), so no JVM runs in the parser image. It
# writes MSPDI XML, which the plan reader reads (server/parser/src/mpp.ts).
# A separate program the parser runs, never linked into our code (the LGPL
# note in THIRD-PARTY-NOTICES.md). MPXJ's version is pinned in
# server/parser/mpp/pom.xml, and its own pom pins what it brings; the
# parser's health says the version (`mpxj`).
# The jars and our class: Maven and the JDK, pinned by their multi-arch
# index digests (amd64 and arm64).
FROM maven:3.9.16-eclipse-temurin-25@sha256:93b8a14ea2f412782e4e842651273b4d903e35cc496284f178fbbe2d67d00976 AS mpxj-jars
WORKDIR /mpp
COPY server/parser/mpp/pom.xml server/parser/mpp/MppToMspdi.java ./
RUN mvn -B -q dependency:copy-dependencies -DincludeScope=runtime -DoutputDirectory=/jars \
    && mkdir /classes \
    && javac --release 25 -cp '/jars/*' -d /classes MppToMspdi.java
# The native program: GraalVM CE 25.0.2, pinned by its index digest. What
# MPXJ looks up by name at run time (its reader of each Project version, the
# JAXB of the XML writer) is found by GraalVM's tracing agent, run here on
# MPXJ's own made-up samples of Project 98 to 2010 and later
# (server/parser/mpp/samples), so an MPXJ bump needs no hand-kept list: the
# build traces it again. -march=compatibility: any x86-64 or arm64 CPU, not
# only the build machine's. -J-Xmx9g: the build's own heap, measured at a
# 9.8 GB peak on amd64, within a 16 GB CI runner. The last step converts
# every sample with the native program, so a reader the trace missed fails
# the build, not a box: each plan gives its tasks, the password sample exit
# 3, a cut copy and a file that is no plan exit 4.
FROM ghcr.io/graalvm/native-image-community:25.0.2@sha256:0d936f32bb8acb5bc60c41b33e05f064d7a6aaf36b726538296c54949bd4a3c0 AS mpxj-build
COPY --from=mpxj-jars /jars /jars
COPY --from=mpxj-jars /classes /classes
COPY server/parser/mpp/samples /samples
WORKDIR /work
RUN for f in /samples/*.mpp; do \
      java -agentlib:native-image-agent=config-merge-dir=/trace -cp '/classes:/jars/*' \
        MppToMspdi "$f" "/work/$(basename "$f").xml" || [ "$f" = /samples/password-mpp9.mpp ] || exit 1; \
    done
RUN mkdir /out \
    && native-image -J-Xmx9g --no-fallback -march=compatibility -H:+AddAllCharsets \
       -H:ConfigurationFileDirectories=/trace -cp '/classes:/jars/*' -o /out/mpp-to-mspdi MppToMspdi
RUN set -e; cd /work; /out/mpp-to-mspdi --version | grep -qx 'mpxj [0-9.]*'; \
    for f in /samples/*.mpp; do \
      if [ "$f" = /samples/password-mpp9.mpp ]; then \
        e=0; /out/mpp-to-mspdi -Xmx256m "$f" out.xml || e=$?; [ "$e" = 3 ]; \
      else \
        /out/mpp-to-mspdi -Xmx256m "$f" out.xml; grep -q '<Task>' out.xml; \
      fi; \
    done; \
    head -c 20000 /samples/plan-mpp9.mpp > cut.mpp; \
    e=0; /out/mpp-to-mspdi cut.mpp out.xml || e=$?; [ "$e" = 4 ]; \
    echo 'no plan' > none.mpp; \
    e=0; /out/mpp-to-mspdi none.mpp out.xml || e=$?; [ "$e" = 4 ]

# ── 1b. parser-base: the parser's programs, BEFORE any source ──────────────
# ffmpeg and the CAD tier's Python depend on nothing in the source tree, so they are installed on the `modules` stage: these layers
# are rebuilt when the lockfile or this block changes, not on every release.
FROM modules AS parser-base
ENV NODE_ENV=production
# ffmpeg for the audio extract;
# libtiff6 for the raster reader (cad/ee/drawing_raster.py), which reads a 1-bit
# TIFF strip by strip through it, so a 1.4 gigapixel plot stays packed in
# memory. Named here so the image promises it (ffmpeg brings it today).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libtiff6 \
    && rm -rf /var/lib/apt/lists/*
# The CAD tier's Python, from the cad-python stage: one folder, which holds
# the interpreter, its standard library (with venv and the pip that the venv
# starts with) and the libraries it needs. No Debian python3 in this image.
# The import line fails the build when it does not load on this image.
COPY --from=cad-python /opt/python /opt/python
RUN /opt/python/bin/python3.15 -c "import ssl, sqlite3, zlib, bz2, lzma, _ctypes, _decimal, venv, ensurepip"
# CAD tier: ezdwf (MIT, Rust wheel) renders Autodesk DWF plot-set sheets;
# matplotlib is its raster backend. ezdxf parses and renders the document
# (the one code path downstream of the readers). ezdwg (MIT, Rust core) reads
# AutoCAD DWG into an ezdxf document (cad/ee/dwg_read.py). All pinned: their
# versions decide the rendered pixels, and ezdwf is pre-alpha. ezdwg installs
# from the ezdwg-build stage's wheel: upstream main's build of the reader (see
# that stage for the way to an official release).
# ezdgn (MIT, Rust core) reads MicroStation DGN (V8, V7 2D) into an ezdxf
# document (cad/ee/dgn_read.py). It installs from the ezdgn-build stage's wheel:
# upstream main's build with the DGN data reader (see that stage for the way
# to a PyPI release).
# ezdxf installs from the ezdxf-build stage's wheel: our fork's build of
# 1.4.5, whose hatch patterns draw the same in every process (see that stage
# for the way back to a PyPI release). The last line fails the build on a
# wheel with no C extensions.
COPY --from=ezdwg-build /wheels /tmp/ezdwg-wheels
COPY --from=ezdgn-build /wheels /tmp/ezdgn-wheels
COPY --from=ezdxf-build /wheels /tmp/ezdxf-wheels
# Every version below comes from server/parser/requirements.txt (pip -c).
COPY server/parser/requirements.txt /opt/cad-requirements.txt
RUN /opt/python/bin/python3.15 -m venv /opt/cad \
    && /opt/cad/bin/pip install --no-cache-dir --only-binary ezdwf -c /opt/cad-requirements.txt ezdwf \
       /tmp/ezdgn-wheels/ezdgn-*.whl /tmp/ezdwg-wheels/ezdwg-*.whl matplotlib /tmp/ezdxf-wheels/ezdxf-1.4.5-*.whl \
    && rm -rf /tmp/ezdwg-wheels /tmp/ezdgn-wheels /tmp/ezdxf-wheels /root/.cache \
    && /opt/cad/bin/python -c "from ezdxf.acc import USE_C_EXT; assert USE_C_EXT"
# OpenCV (Apache-2.0; its wheel bundles FFmpeg, LGPL-2.1) for image
# steps on scan drawings with no model (cad/pdf_eye.py). Pinned and
# binary-only, abi3 manylinux wheels for x86_64 and aarch64. --no-deps keeps
# the numpy that matplotlib brought: it decides the rendered pixels. pip check
# fails the build if that numpy does not meet OpenCV's need, and the import
# fails it if the wheel's libraries do not load.
RUN /opt/cad/bin/pip install --no-cache-dir --no-deps --only-binary :all: \
       -c /opt/cad-requirements.txt opencv-python-headless \
    && /opt/cad/bin/pip check \
    && /opt/cad/bin/python -c "import cv2" \
    && rm -rf /root/.cache
# Large PDFs (task 8d40932a, docs/pipelines.md "Page windows"): qpdf
# (Apache-2.0) cuts a PDF of any size into page windows with no page decode
# (server/parser/src/pdf-split.ts); Tesseract 5 with its English data
# (Apache-2.0) is the local OCR of a scanned book, read with `--psm 3` (never
# 6 on tables); pdfplumber (MIT, on pdfminer.six, MIT) reads a PDF's text
# layer and its tables, and pypdfium2 (Apache-2.0 or BSD-3) draws a page for
# the OCR. No PyMuPDF, no Ghostscript (AGPL). Pinned with every dependency
# pdfminer.six brings (charset-normalizer MIT, cryptography Apache-2.0 or
# BSD-3, cffi MIT, pycparser BSD-3; Pillow is matplotlib's), binary-only,
# --no-deps so nothing comes unpinned; pip check, the import and the
# `--list-langs` check fail the build if they do not load.
RUN apt-get update \
    && apt-get install -y --no-install-recommends qpdf tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && qpdf --version \
    && tesseract --list-langs | grep -qx eng
RUN /opt/cad/bin/pip install --no-cache-dir --no-deps --only-binary :all: \
       -c /opt/cad-requirements.txt \
       pdfplumber pdfminer.six pypdfium2 charset-normalizer cryptography cffi pycparser \
    && /opt/cad/bin/pip check \
    && /opt/cad/bin/python -c "import pdfplumber, pypdfium2" \
    && rm -rf /root/.cache
# No MPLCONFIGDIR here: each job gets its own, inside the job's directory
# (server/parser/src/proc.ts jobEnv), so no job reads a cache another left.
# The Project reader (the mpxj-build stage): one native program, which
# needs only libc and zlib, both in the base image. PARSER_MPP names it for
# the parser (server/parser/src/mpp.ts) and the boot smoke's check.
COPY --from=mpxj-build /out/mpp-to-mspdi /usr/local/bin/mpp-to-mspdi
ENV PARSER_PYTHON=/opt/cad/bin/python \
    PARSER_MPP=/usr/local/bin/mpp-to-mspdi \
    MPLBACKEND=Agg

# ── 1c. parser: the parser service (server/parser) ─────────────────────────
# The readers are the workspace's own modules (@mantle/files/readers/*) and
# their dependencies (pdfjs, exceljs, mammoth, anydoc, canvas). It runs no
# build step and carries no secret (PARSER_TOKEN is its only one). Its one
# mount of data is the folder of own pipeline packages, read-only at
# /pipelines (docs/pipelines.md, "Own pipelines"). Compose gives it its memory limit, its CPU share, a tmpfs for its
# scratch space and a network with no route out (docker-compose.yml); the
# service itself runs every job in its own process (docs/parser.md).
FROM parser-base AS parser
# The DGN reader's source commit (the ezdgn-build stage), for `docker inspect`.
ARG EZDGN_COMMIT
LABEL mantle.ezdgn.commit=$EZDGN_COMMIT
# The DWG reader's source commit (the ezdwg-build stage), for `docker inspect`.
ARG EZDWG_COMMIT
LABEL mantle.ezdwg.commit=$EZDWG_COMMIT
# ezdxf's source commit (the ezdxf-build stage), for `docker inspect`.
ARG EZDXF_COMMIT
LABEL mantle.ezdxf.commit=$EZDXF_COMMIT
COPY . .
# Compose runs this image with a read-only root filesystem and a tmpfs on
# /tmp, where the server keeps nothing: the check after every job wants
# the empty job root alone there (docs/parser.md, "Between jobs"). So no
# Bun transpiler cache, for the server, its jobs and the healthcheck alike
# (each job's own caches sit in its directory, proc.ts jobEnv).
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
# Node leaves the run image: scripts/drop-node.sh, after the last step that
# needs Node. `pnpm` stays as a small command (scripts/pnpm-shim.sh).
RUN sh scripts/drop-node.sh
ENTRYPOINT []
# The base image's unprivileged user: a job that breaks out of its reader
# still holds no root and no write access to the workspace.
USER node
EXPOSE 8095
# Bun itself, as in the server image: SIGTERM reaches the server's handler.
# `env -C` sets the package folder and execs bun, so no process stays above
# it. --no-env-file: compose gives the environment.
CMD ["env", "-C", "server/parser", "bun", "--no-env-file", "src/main.ts"]

# ── 1d. sync: the Sync sidecar (server/sync; docs/services.md, "Sync") ──────
# The optional service for everything that syncs with an outside account. It
# carries the workspace (`deps`, the same layers as the server image's base,
# so a box that has the server image pulls little more) plus the rclone binary, copied
# from the pinned official image (MIT). No rclone daemon runs: a file job runs
# one short rclone command and ends (Sync plan, M0).
# rclone v1.76.0, pinned by its multi-arch index digest (amd64 and arm64):
# a moved tag cannot change the build.
FROM rclone/rclone:1.76.0@sha256:7cbeec24a44f206067597c0368be4de90ae19a64d5113c7d1938bd737a81e466 AS rclone-binary
FROM deps AS sync
COPY --from=rclone-binary /usr/local/bin/rclone /usr/local/bin/rclone
ENV NODE_ENV=production
RUN rclone version >/dev/null
# Node leaves the run image, as in the server image.
RUN sh scripts/drop-node.sh
ENTRYPOINT []
USER node
EXPOSE 8099
CMD ["scripts/run-service.sh", "server/sync", "src/main.ts"]

# ── 2. server: backend runtime image — workspace + generated assets ─────────
# Carries source + node_modules + the generated runtime assets (app-runtime,
# share-runtime, route manifest), so the SAME image can run the Hono web
# server, the agent, the workers, and the migrator — selected by the compose
# `command:` per service. Defaults to the web server. There is no compile
# step: Bun runs the raw TypeScript of server/web, server/api and every worker.
# Bun runs every service (scripts/run-service.sh) and migrate's steps.
# Node runs the web build below, then leaves the image.
FROM deps AS server
ENV NODE_ENV=production
# The checks' floor (migration 0301): migrate raises a check below on that no
# recorded lowering covers. A box kept below on on purpose sets keep in its
# .env (docs/update-prod.md, "Keep one box below on, on purpose").
ENV MANTLE_CHECK_FLOOR=raise
# pg_dump for the scheduled-backup feature (/settings/backups). Must be the
# pgdg client — the distro default lags (bookworm shipped 15, trixie 17), and
# pg_dump refuses servers newer than itself. The repo codename is DERIVED from
# the base image, not hardcoded: node:24-slim was bookworm, node:26-slim is
# trixie, and a stale hardcoded codename fails the apt install outright (that
# is exactly what the Node 24 → 26 bump hit). curl is installed and purged in
# the same layer; the pgdg keyring + client stay.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
         -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && . /etc/os-release \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] http://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
         > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && apt-get purge -y curl && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*
# NOTE: no browser in this image. The Pages → PDF export drives the `browser`
# compose sidecar (browserless/chromium) over websocket via puppeteer-core —
# see server/web/lib/render-pdf.ts and the compose service definition.
# Build identity — surfaced next to the wordmark + at /api/version. `.git` is
# excluded from the build context (.dockerignore), so next.config.ts can't read
# the SHA inside the image; the build script (scripts/docker-build-push.sh)
# passes it in. Empty defaults keep a bare `docker build .` working.
ARG MANTLE_GIT_SHA=""
ARG MANTLE_BUILD_TIME=""
ENV MANTLE_GIT_SHA=$MANTLE_GIT_SHA
ENV MANTLE_BUILD_TIME=$MANTLE_BUILD_TIME
# Generate the runtime assets: mini-app runtime (public/app-runtime), the
# route manifest, and the share-runtime bundle (Tailwind styles + share
# islands + KaTeX) for the server-rendered /s + /print surfaces.
RUN bun run --cwd server/web build
# The newest country file for the sign-in countries rule (docs/policy.md), so
# each release has the ranges of its day. After MANTLE_GIT_SHA, so no cached
# layer answers for a new commit. A failed download never stops a release: the
# file in the repo stays.
RUN timeout 120 bun run --cwd server/web sign-in-country:update \
    || echo "WARNING: country file not updated, the one in the repo stays"
# Node leaves the run image: scripts/drop-node.sh, after the last step that
# needs Node. `pnpm` stays as a small command (scripts/pnpm-shim.sh).
RUN sh scripts/drop-node.sh
ENTRYPOINT []
# Release-owned deploy files, embedded so (a) the updater sidecar can extract
# the CANONICAL docker-compose.yml for this exact release from the already-
# pulled image (in-band — no extra network fetch) and refresh a pristine box
# copy, and (b) the web app can fingerprint the canonical to flag compose
# drift on /settings/updates. Kept AFTER the build layer: compose edits must
# not invalidate the (expensive) asset-generation cache. See
# infra/updater/updater.sh (compose refresh) + docs/deploy.md.
COPY docker-compose.yml /app/release/docker-compose.yml
COPY docker-compose.client.yml /app/release/docker-compose.client.yml
COPY docker-compose.core.yml /app/release/docker-compose.core.yml
COPY infra/caddy/Caddyfile /app/release/Caddyfile
COPY infra/caddy/shapes /app/release/caddy-shapes
COPY infra/livekit/livekit.yaml /app/release/livekit.yaml
COPY infra/updater/updater.sh /app/release/updater.sh
# The host's security checks, run from here by the updater (infra/host-check).
COPY infra/host-check/host-check.sh /app/release/host-check.sh
# The OPERATOR scripts a box runs by hand (db-dump, db-restore, sanity,
# compose-adopt, uninstall) and the configurator install.sh delegates to.
# Release-owned like compose and the Caddyfile since v0.232.137: until then a
# box ran whatever install.sh fetched the day it was built, FOREVER, because
# nothing refreshed scripts/. That is not theoretical — jason-prod's
# compose-adopt.sh was three releases stale, so `--apply` installed a compose
# binding infra/caddy/{shapes,conf.d} while knowing nothing about either, and
# the next `up -d` would have had Docker create both as root-owned strays with
# the front door still on the old Caddyfile. See infra/updater/updater.sh
# (refresh_scripts) + docs/deploy.md.
COPY scripts/db-dump.sh /app/release/scripts/db-dump.sh
COPY scripts/db-restore.sh /app/release/scripts/db-restore.sh
COPY scripts/install.sh /app/release/scripts/install.sh
COPY scripts/sanity.sh /app/release/scripts/sanity.sh
COPY scripts/compose-adopt.sh /app/release/scripts/compose-adopt.sh
COPY scripts/uninstall.sh /app/release/scripts/uninstall.sh
COPY scripts/onboard.sh /app/release/scripts/onboard.sh
COPY scripts/peer-link.sh /app/release/scripts/peer-link.sh
# The jackdaw client tag this server release was tested against (the "release
# pair"). The updater reads it from the TARGET image during a roll and moves
# the client stack to it — the client image versions on its own stream since
# the repo split, so without this the client either floats on :latest
# (untested pairings) or sits on a hand pin forever (no UI updates).
COPY client-pair.tag /app/release/client-tag
EXPOSE 3000
# scripts/run-service.sh execs Bun itself, with no package manager above it. Never the run-script form:
# A package script (`bun run start`) interposes an `sh -c` layer that swallows SIGTERM, so a
# stop would burn the whole grace period before SIGKILL (the v0.202.0 audit).
# Compose gives the service `init: true`: tini is PID 1 and the runtime its
# child.
CMD ["scripts/run-service.sh", "server/web", "server/main.ts"]

# The owner-UI (client) image moved to the mantle-client repo at the split
# (2026-08-13): https://github.com/crossworks-engineering/mantle-client
