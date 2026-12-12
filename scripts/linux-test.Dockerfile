# The Linux machine scripts/linux-test.sh runs Mirador's checks on: Bun, Node (for the Playwright runner and pi), Claude
# Code, opencode, pi, Codex, Copilot, Playwright's Chromium, and WebKitGTK with a virtual display, the Linux desktop app's engine, which
# e2e/canvas-webkitgtk.spec.ts shows canvas pages in. As a non-root user because Claude Code refuses to skip permission
# prompts as root.
FROM ubuntu:24.04

# .bun-version names the Bun, which build_image passes in.
ARG BUN_VERSION
ARG NODE_VERSION=22.23.3
ARG OPENCODE_VERSION=2.0.27
ARG CLAUDE_CODE_VERSION=2.1.335
ARG PI_VERSION=1.3.0
# The Codex codex-acp carries.
ARG CODEX_VERSION=0.165.0
# The Copilot CLI the Copilot e2e spec drives against the scripted model.
ARG COPILOT_VERSION=1.0.105
# The Playwright build_image passes in, from package.json's "@playwright/test".
ARG PLAYWRIGHT_VERSION

# Prefer IPv4 when both families resolve, so a build machine whose IPv6 route blackholes traffic does not time out on
# apt, npm, Bun, or Playwright downloads, while IPv6-only hosts still fall back to IPv6.
RUN echo "precedence ::ffff:0:0/96 100" >> /etc/gai.conf

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl fish git openssl unzip xz-utils && rm -rf /var/lib/apt/lists/*
RUN arch=$(dpkg --print-architecture | sed 's/amd64/x64/') \
 && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1 \
 && NODE_OPTIONS=--dns-result-order=ipv4first npm install --global "@earendil-works/pi-coding-agent@${PI_VERSION}" "@openai/codex@${CODEX_VERSION}" "@github/copilot@${COPILOT_VERSION}" && npm cache clean --force

USER ubuntu
WORKDIR /home/ubuntu
ENV MIRADOR_E2E_CODEX=1
ENV PATH=/home/ubuntu/.bun/bin:/home/ubuntu/.opencode/bin:/home/ubuntu/.local/bin:$PATH
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}" \
 && curl -fsSL https://opencode.ai/v2/install | bash -s -- --version "${OPENCODE_VERSION}" --no-modify-path \
 && curl -fsSL https://claude.ai/install.sh | bash -s "${CLAUDE_CODE_VERSION}" \
 && mkdir -p .bun/install/cache

USER root
RUN NODE_OPTIONS=--dns-result-order=ipv4first /home/ubuntu/.bun/bin/bunx playwright@${PLAYWRIGHT_VERSION} install-deps chromium webkit && rm -rf /var/lib/apt/lists/*

USER ubuntu
RUN NODE_OPTIONS=--dns-result-order=ipv4first bunx playwright@${PLAYWRIGHT_VERSION} install chromium webkit

USER root
RUN apt-get update && apt-get install -y --no-install-recommends libwebkit2gtk-4.1-0 xvfb xauth && rm -rf /var/lib/apt/lists/*
USER ubuntu
