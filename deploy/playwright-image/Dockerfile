# The browser image the styleguide gate and the security lab run in (issue #181).
#
# Microsoft's Playwright image at the version e2e pins, by digest, plus the
# Ubuntu fixes for the packages the image scan names. Never built or pulled by
# hand: `scripts/playwright-image.sh` builds it when the tag is missing or this
# file changed, and prints the tag.
#
# What is upgraded is a list, not `apt-get upgrade`: a screenshot baseline is
# only comparable with one rasterised by the same Chromium, fonts and
# rendering libraries, so nothing that draws is touched here. A package the
# release scan names as fixable is added to the list; moving the base is
# moving @playwright/test in e2e and security-lab with it.
#
# npm is removed: the gate and the lab call node_modules/.bin directly, and
# the copy bundled with Node was the image's other source of findings.
FROM mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27

USER root
RUN apt-get update \
 && apt-get install -y --only-upgrade --no-install-recommends \
      apt libapt-pkg6.0t64 \
      dbus dbus-bin dbus-daemon dbus-session-bus-common dbus-system-bus-common \
      dbus-user-session libdbus-1-3 \
      libbrotli1 libc-bin libc6 libssl3t64 openssl login passwd \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/lib/node_modules/npm /usr/bin/npm /usr/bin/npx

USER pwuser
