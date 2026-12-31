# Pinned toolchain image for the docker and podman sandbox backends.
#
# The backend runs this image with `--read-only --tmpfs /tmp --user <uid>:<gid>
# --pull=never` and no host home mount, so every tool is installed world-readable
# under /opt, every writable default points at /tmp, and nothing is copied from
# the host.
#
# The Swift profile requires macOS and Xcode; Swift, Xcode and macOS tooling are
# intentionally not installed in this Linux image.

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

ARG TARGETARCH

ARG NODE_VERSION=24.24.0
ARG NODE_SHA256_AMD64=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
ARG NODE_SHA256_ARM64=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31
ARG BUN_VERSION=1.4.4
ARG BUN_SHA256_AMD64=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
ARG BUN_SHA256_ARM64=baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e
ARG PNPM_VERSION=12.31.0
ARG YARN_VERSION=4.19.0
ARG PYRIGHT_VERSION=1.1.414
ARG BIOME_VERSION=2.6.12
ARG PRETTIER_VERSION=3.10.3
ARG ESLINT_VERSION=10.17.0
ARG TYPESCRIPT_VERSION=7.1.2
ARG VITEST_VERSION=5.1.2
ARG JEST_VERSION=30.5.2
ARG UV_VERSION=0.14.0
ARG UV_SHA256_AMD64=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9
ARG UV_SHA256_ARM64=8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef
ARG RUFF_VERSION=0.17.8
ARG MYPY_VERSION=2.5.0
ARG PYTEST_VERSION=9.2.0
ARG YAMLLINT_VERSION=1.38.0
ARG GO_VERSION=1.27.5
ARG GO_SHA256_AMD64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
ARG GO_SHA256_ARM64=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
ARG GOLANGCI_LINT_VERSION=2.16.0
ARG GOLANGCI_LINT_SHA256_AMD64=9bb2f6f4a1d527a30f4dbf185efcb6435e86578f3bef62eb0a476467ca15e758
ARG GOLANGCI_LINT_SHA256_ARM64=528fd13315d32c624407cbd1f8e0193cbb469c3911ff5c998fbc5a40091e1066
ARG RUSTUP_VERSION=1.29.4
ARG RUSTUP_SHA256_AMD64=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
ARG RUSTUP_SHA256_ARM64=62688ed6e38d7331725d3d7d6029811188350be85d74f07f6edf22929a8a9125
ARG RUST_VERSION=1.101.0
ARG HELM_VERSION=4.3.3
ARG HELM_SHA256_AMD64=6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656
ARG HELM_SHA256_ARM64=4df87b2eb63600185b960efb3eb16524e4cc50a0165555943639fae4ca462637
ARG HELM_UNITTEST_VERSION=1.3.0
ARG HELM_UNITTEST_SHA256_AMD64=086174ce86e866266a70d1144764a8eac7dc04b9825141df09df0900773b040a
ARG HELM_UNITTEST_SHA256_ARM64=166bb056a03bd3d06bd7621157c01a3d386b17461a0a0f776311fe2670346e52
ARG KUBECONFORM_VERSION=0.8.0
ARG KUBECONFORM_SHA256_AMD64=9bc2bffbf71f261128533edaf912153948b7ff238f9a531ae6d34466ec287883
ARG KUBECONFORM_SHA256_ARM64=1f53fc8e81258197a35e8603054162a5af1de8c5af13746c71ab680d9534ed87

# Native build prerequisites plus the Tauri Linux libraries (webkit2gtk, GTK,
# appindicator, rsvg and xdo). Apt packages follow the pinned base repositories.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      unzip \
      xz-utils \
      build-essential \
      pkg-config \
      file \
      patchelf \
      libssl-dev \
      zlib1g-dev \
      libffi-dev \
      python3 \
      python3-dev \
      python3-venv \
      libwebkit2gtk-4.1-dev \
      libgtk-3-dev \
      libayatana-appindicator3-dev \
      librsvg2-dev \
      libxdo-dev; \
    rm -rf /var/lib/apt/lists/*

# Every writable default lives under /tmp because the root filesystem is mounted
# read-only at runtime and the container runs as an arbitrary uid.
ENV PATH=/opt/node/bin:/opt/bun/bin:/opt/npm-tools/bin:/opt/uv:/opt/pyvenv/bin:/opt/go/bin:/opt/golangci-lint:/opt/kubeconform:/opt/helm/bin:/opt/cargo/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME=/tmp \
    TMPDIR=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    npm_config_cache=/tmp/.npm \
    npm_config_store_dir=/tmp/.pnpm-store \
    BUN_INSTALL=/opt/bun \
    BUN_INSTALL_CACHE_DIR=/tmp/.bun-cache \
    YARN_CACHE_FOLDER=/tmp/.yarn-cache \
    UV_CACHE_DIR=/tmp/.uv-cache \
    PYTHONDONTWRITEBYTECODE=1 \
    GOPATH=/tmp/go \
    GOMODCACHE=/tmp/go/pkg/mod \
    GOCACHE=/tmp/go-build \
    GOTOOLCHAIN=local \
    GOLANGCI_LINT_CACHE=/tmp/.golangci-lint \
    RUSTUP_HOME=/opt/rustup \
    CARGO_HOME=/tmp/.cargo \
    CARGO_TARGET_DIR=/tmp/cargo-target \
    HELM_CACHE_HOME=/tmp/.helm/cache \
    HELM_CONFIG_HOME=/tmp/.helm/config \
    HELM_DATA_HOME=/tmp/.helm/data \
    HELM_PLUGINS=/opt/helm/plugins

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) node_arch=x64; node_sha="${NODE_SHA256_AMD64}" ;; \
      arm64) node_arch=arm64; node_sha="${NODE_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/node; \
    curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    echo "${node_sha}  /tmp/node.tar.xz" | sha256sum -c -; \
    tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1; \
    ln -s /opt/node/bin/node /usr/local/bin/node; \
    ln -s /opt/node/bin/npm /usr/local/bin/npm; \
    ln -s /opt/node/bin/npx /usr/local/bin/npx; \
    rm -f /tmp/node.tar.xz

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) bun_arch=x64; bun_sha="${BUN_SHA256_AMD64}" ;; \
      arm64) bun_arch=aarch64; bun_sha="${BUN_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/bun/bin; \
    curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${bun_arch}.zip"; \
    echo "${bun_sha}  /tmp/bun.zip" | sha256sum -c -; \
    unzip -q /tmp/bun.zip -d /tmp/bun-unpack; \
    install -m 0755 "/tmp/bun-unpack/bun-linux-${bun_arch}/bun" /opt/bun/bin/bun; \
    ln -s /opt/bun/bin/bun /usr/local/bin/bun; \
    rm -rf /tmp/bun.zip /tmp/bun-unpack

RUN set -eux; \
    mkdir -p /opt/npm-tools; \
    npm install --global --prefix /opt/npm-tools --no-audit --no-fund \
      "pnpm@${PNPM_VERSION}" \
      "@yarnpkg/cli-dist@${YARN_VERSION}" \
      "pyright@${PYRIGHT_VERSION}" \
      "@biomejs/biome@${BIOME_VERSION}" \
      "prettier@${PRETTIER_VERSION}" \
      "eslint@${ESLINT_VERSION}" \
      "typescript@${TYPESCRIPT_VERSION}" \
      "vitest@${VITEST_VERSION}" \
      "jest@${JEST_VERSION}"; \
    ln -s /opt/npm-tools/bin/pnpm /usr/local/bin/pnpm; \
    ln -s /opt/npm-tools/bin/yarn /usr/local/bin/yarn; \
    ln -s /opt/npm-tools/bin/pyright /usr/local/bin/pyright; \
    rm -rf /tmp/.npm /tmp/.cache

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) uv_arch=x86_64; uv_sha="${UV_SHA256_AMD64}" ;; \
      arm64) uv_arch=aarch64; uv_sha="${UV_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/uv; \
    curl -fsSL -o /tmp/uv.tar.gz "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${uv_arch}-unknown-linux-gnu.tar.gz"; \
    echo "${uv_sha}  /tmp/uv.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/uv.tar.gz -C /opt/uv --strip-components=1; \
    ln -s /opt/uv/uv /usr/local/bin/uv; \
    ln -s /opt/uv/uvx /usr/local/bin/uvx; \
    rm -f /tmp/uv.tar.gz

RUN set -eux; \
    uv venv --python /usr/bin/python3 /opt/pyvenv; \
    uv pip install --python /opt/pyvenv/bin/python \
      "ruff==${RUFF_VERSION}" \
      "mypy==${MYPY_VERSION}" \
      "pytest==${PYTEST_VERSION}" \
      "yamllint==${YAMLLINT_VERSION}"; \
    ln -s /opt/pyvenv/bin/ruff /usr/local/bin/ruff; \
    ln -s /opt/pyvenv/bin/mypy /usr/local/bin/mypy; \
    ln -s /opt/pyvenv/bin/pytest /usr/local/bin/pytest; \
    ln -s /opt/pyvenv/bin/yamllint /usr/local/bin/yamllint; \
    rm -rf /tmp/.uv-cache /tmp/.cache

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) go_arch=amd64; go_sha="${GO_SHA256_AMD64}" ;; \
      arm64) go_arch=arm64; go_sha="${GO_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/go.tar.gz "https://go.dev/dl/go${GO_VERSION}.linux-${go_arch}.tar.gz"; \
    echo "${go_sha}  /tmp/go.tar.gz" | sha256sum -c -; \
    rm -rf /opt/go; \
    tar -xzf /tmp/go.tar.gz -C /opt; \
    ln -s /opt/go/bin/go /usr/local/bin/go; \
    ln -s /opt/go/bin/gofmt /usr/local/bin/gofmt; \
    rm -f /tmp/go.tar.gz

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) go_arch=amd64; golangci_sha="${GOLANGCI_LINT_SHA256_AMD64}" ;; \
      arm64) go_arch=arm64; golangci_sha="${GOLANGCI_LINT_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/golangci-lint.tar.gz "https://github.com/golangci/golangci-lint/releases/download/v${GOLANGCI_LINT_VERSION}/golangci-lint-${GOLANGCI_LINT_VERSION}-linux-${go_arch}.tar.gz"; \
    echo "${golangci_sha}  /tmp/golangci-lint.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/golangci-lint.tar.gz -C /tmp; \
    mv "/tmp/golangci-lint-${GOLANGCI_LINT_VERSION}-linux-${go_arch}" /opt/golangci-lint; \
    ln -s /opt/golangci-lint/golangci-lint /usr/local/bin/golangci-lint; \
    rm -f /tmp/golangci-lint.tar.gz

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) rustup_triple=x86_64-unknown-linux-gnu; rustup_sha="${RUSTUP_SHA256_AMD64}" ;; \
      arm64) rustup_triple=aarch64-unknown-linux-gnu; rustup_sha="${RUSTUP_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/rustup-init "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/${rustup_triple}/rustup-init"; \
    echo "${rustup_sha}  /tmp/rustup-init" | sha256sum -c -; \
    chmod +x /tmp/rustup-init; \
    RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain "${RUST_VERSION}" --component rustfmt --component clippy; \
    ln -s /opt/cargo/bin/rustup /usr/local/bin/rustup; \
    ln -s /opt/cargo/bin/cargo /usr/local/bin/cargo; \
    ln -s /opt/cargo/bin/rustc /usr/local/bin/rustc; \
    ln -s /opt/cargo/bin/rustfmt /usr/local/bin/rustfmt; \
    ln -s /opt/cargo/bin/cargo-clippy /usr/local/bin/cargo-clippy; \
    ln -s /opt/cargo/bin/clippy-driver /usr/local/bin/clippy-driver; \
    rm -f /tmp/rustup-init

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) go_arch=amd64; helm_sha="${HELM_SHA256_AMD64}"; helm_unittest_sha="${HELM_UNITTEST_SHA256_AMD64}" ;; \
      arm64) go_arch=arm64; helm_sha="${HELM_SHA256_ARM64}"; helm_unittest_sha="${HELM_UNITTEST_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/helm/bin /opt/helm/plugins/unittest; \
    curl -fsSL -o /tmp/helm.tar.gz "https://get.helm.sh/helm-v${HELM_VERSION}-linux-${go_arch}.tar.gz"; \
    echo "${helm_sha}  /tmp/helm.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/helm.tar.gz -C /tmp; \
    install -m 0755 "/tmp/linux-${go_arch}/helm" /opt/helm/bin/helm; \
    ln -s /opt/helm/bin/helm /usr/local/bin/helm; \
    curl -fsSL -o /tmp/helm-unittest.tgz "https://github.com/helm-unittest/helm-unittest/releases/download/v${HELM_UNITTEST_VERSION}/helm-unittest-linux-${go_arch}-${HELM_UNITTEST_VERSION}.tgz"; \
    echo "${helm_unittest_sha}  /tmp/helm-unittest.tgz" | sha256sum -c -; \
    tar -xzf /tmp/helm-unittest.tgz -C /opt/helm/plugins/unittest; \
    chmod +x /opt/helm/plugins/unittest/untt-linux-*; \
    rm -rf /tmp/helm.tar.gz "/tmp/linux-${go_arch}" /tmp/helm-unittest.tgz

RUN set -eux; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac; \
    case "$arch" in \
      amd64) go_arch=amd64; kubeconform_sha="${KUBECONFORM_SHA256_AMD64}" ;; \
      arm64) go_arch=arm64; kubeconform_sha="${KUBECONFORM_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/kubeconform; \
    curl -fsSL -o /tmp/kubeconform.tar.gz "https://github.com/yannh/kubeconform/releases/download/v${KUBECONFORM_VERSION}/kubeconform-linux-${go_arch}.tar.gz"; \
    echo "${kubeconform_sha}  /tmp/kubeconform.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/kubeconform.tar.gz -C /opt/kubeconform; \
    ln -s /opt/kubeconform/kubeconform /usr/local/bin/kubeconform; \
    rm -f /tmp/kubeconform.tar.gz

RUN set -eux; \
    chmod -R a+rX /opt; \
    rm -rf /tmp/*

# Build-time verification: a missing or broken tool fails the image build.
RUN set -eux; \
    node --version; \
    npm --version; \
    bun --version; \
    pnpm --version; \
    yarn --version; \
    python3 --version; \
    uv --version; \
    ruff --version; \
    pyright --version; \
    biome --version; \
    prettier --version; \
    eslint --version; \
    tsc --version; \
    vitest --version; \
    jest --version; \
    mypy --version; \
    pytest --version; \
    go version; \
    command -v gofmt; \
    printf 'package main\n' | gofmt >/dev/null; \
    golangci-lint --version; \
    rustup --version; \
    cargo --version; \
    rustc --version; \
    rustfmt --version; \
    cargo clippy --version; \
    helm version --short; \
    helm plugin list | grep -q '^unittest'; \
    yamllint --version; \
    kubeconform -v; \
    git --version; \
    pkg-config --version; \
    pkg-config --exists webkit2gtk-4.1; \
    printf 'Tauri webkit2gtk: %s\n' "$(pkg-config --modversion webkit2gtk-4.1)"