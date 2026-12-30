# titanwest/mantle-edge-guard: the front door with the edge guard in it.
# The same Caddy version as docker-compose.yml pins, built with the CrowdSec
# plugin, and the CrowdSec engine beside it. What it does and how to bump a
# version: README.md in this folder.
#
# Pinned: the base images by digest, the Go modules by version (checked
# against the Go checksum database), the CrowdSec rules and lists by commit.
# Nothing is fetched from CrowdSec's hub, here or on a box.

ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
ARG CROWDSEC_IMAGE=crowdsecurity/crowdsec:v1.8.3@sha256:37c8e8120838a18e1e27e1cd175764018143121972f3934ae801129fcc3c3c42
ARG GO_IMAGE=golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa

FROM ${CROWDSEC_IMAGE} AS crowdsec

# Caddy with the plugin. Cross-compiled on the build host's own platform.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS caddy
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY caddy/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
  go build -mod=readonly -trimpath -ldflags '-s -w' -tags nobadger,nomysql,nopgx -o /caddy .

# The CrowdSec rules this image runs, and no others: rules.txt names them.
FROM --platform=$BUILDPLATFORM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS rules
ADD https://github.com/crowdsecurity/hub.git#a9869b70d510fbf3b1421f05c8033cd98ee3efb2 /hub
ADD https://github.com/crowdsecurity/sec-lists.git#52520915b6b6c5d2c946a7c7b2a0d9834edb6928 /lists
COPY rules.txt pick-rules.sh /
RUN sh /pick-rules.sh /hub /lists /rules.txt /out

FROM ${CADDY_IMAGE}
RUN addgroup -S -g 8421 guard && adduser -S -D -H -u 8421 -G guard -s /sbin/nologin guard
COPY --from=caddy /caddy /usr/bin/caddy
COPY --from=crowdsec /usr/local/bin/crowdsec /usr/local/bin/cscli /usr/local/bin/
COPY --from=crowdsec /staging/etc/crowdsec/patterns /etc/crowdsec/patterns
COPY --from=rules /out/ /
COPY crowdsec/ /etc/crowdsec/
COPY guard/ /etc/caddy/guard/
# Written at each start from MANTLE_EDGE_GUARD_ALLOW.
RUN ln -s /run/edge-guard/allow.yaml /etc/crowdsec/parsers/s02-enrich/mantle-allow.yaml
COPY entrypoint.sh /usr/local/bin/edge-guard
COPY guard-cli.sh /usr/local/bin/guard
COPY pull-list.sh /usr/local/bin/edge-guard-pull-list
COPY report.sh /usr/local/bin/edge-guard-report
COPY blocks.awk /usr/local/share/edge-guard/
RUN chmod 755 /usr/local/bin/edge-guard* /usr/local/bin/guard
ENTRYPOINT ["edge-guard"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
