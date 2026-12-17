# The render image for this deployment: pandoc/extra plus the fonts a document
# template here may ask for.
#
# pandoc/extra ships a TinyTeX-sized TeX Live. It has everything the built-in
# Eisvogel template needs, but not the display faces a letterhead uses, and a
# build container runs with --network none, so nothing can be fetched at build
# time. Whatever a template wants has to be in the image.
#
#   docker build -t exocortex-render:latest deploy/render-image
#
# Then point the deployment-wide setting `render.image` (and, if the same faces
# should be available to LaTeX projects, `projects.image`) at the tag.
#
# The base is pinned by digest, so a rebuild changes only what this file says.
# Moving it is a decision: take the newest pandoc/extra Alpine tag, write its
# digest here, rebuild and run a render and a project build. `apk upgrade`
# takes the Alpine fixes published since that image was made, so a rebuild is
# also how this image catches up between pandoc releases.
FROM pandoc/extra:3.14.0.0-alpine@sha256:71b049124b0a424bdaa89a7efb33c94f1d0fcde0801ebc6942a91bcd089fedbe
USER root
RUN apk upgrade --no-cache
RUN tlmgr update --self \
 && tlmgr install raleway calligra calligra-type1 fundus-calligra fontawesome parskip ragged2e \
 && luaotfload-tool -u -f || true
# The broker runs every build as nobody:nogroup whatever this says
# (packages/sandbox/src/policy.ts); saying it here as well keeps a container
# started by hand from running as root.
USER 65534:65534
