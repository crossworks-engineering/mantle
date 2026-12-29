import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAppFrameCsp } from '@mantle/share-ui/app-frame-html';
import { buildCanvasFrameCsp } from '@mantle/share-ui/canvas-frame-html';

/**
 * The front door is ONE release-owned Caddyfile plus shape files, wired into
 * compose, the image and the updater. Each piece is a plain file with no
 * type-checker over it, so this pins the wiring: a rename or a dropped mount
 * here shows up in CI instead of as a box with no routing after a roll.
 */
const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('infra/caddy layout', () => {
  it('ships one Caddyfile that imports the shape by env and the conf.d drop-ins', () => {
    const caddy = read('infra/caddy/Caddyfile');
    expect(caddy).toContain('import /etc/caddy/shapes/{$MANTLE_CADDY_SHAPE:same-origin}.caddy');
    expect(caddy).toContain('import /etc/caddy/conf.d/*.caddy');
    expect(caddy).toContain('max_size {$MANTLE_MAX_BODY_SIZE:1GB}');
    expect(caddy).not.toContain('max_size 100MB');
    expect(existsSync(join(ROOT, 'infra/caddy/Caddyfile.same-origin'))).toBe(false);
  });

  it('ships both shapes, each routing to the server app', () => {
    for (const shape of ['same-origin', 'split']) {
      const body = read(`infra/caddy/shapes/${shape}.caddy`);
      expect(body).toContain('reverse_proxy web:3000');
      expect(body).not.toMatch(/^\s*\{\$MANTLE_SITE_ADDRESS/m); // no site blocks inside a shape
    }
    expect(read('infra/caddy/shapes/same-origin.caddy')).toContain('reverse_proxy client-web:3000');
  });

  it('same-origin sends the SCIM routes to the server (an identity provider calls /scim/v2)', () => {
    const line =
      read('infra/caddy/shapes/same-origin.caddy').match(/^@server path (.+)$/m)?.[1] ?? '';
    expect(line.split(' ')).toContain('/scim/*');
  });

  it('same-origin sends every runtime bundle the server serves to the server', () => {
    // A runtime bundle is loaded by a sandboxed frame (a canvas, a mini app,
    // a share island) that sends no cookies: on the client app it meets a
    // login redirect and the frame stays blank. Every /<x>-runtime/* prefix
    // static.ts serves must be a server path in the same-origin shape.
    const served = [
      ...read('server/web/server/static.ts').matchAll(/'\/([a-z-]+-runtime)\/\*'/g),
    ].map((m) => m[1]);
    expect(new Set(served)).toEqual(new Set(['app-runtime', 'canvas-runtime', 'share-runtime']));
    const line =
      read('infra/caddy/shapes/same-origin.caddy').match(/^@server path (.+)$/m)?.[1] ?? '';
    for (const prefix of served) expect(line.split(' ')).toContain(`/${prefix}/*`);
  });

  it('same-origin sends every path a sandboxed frame loads from the box to the server', () => {
    // The frame's origin is 'null': a script, style or font it loads from the
    // box is a cross-origin fetch with no cookies. Only the server answers
    // those CORS-open, so every box path in a frame CSP must be a server path.
    const ORIGIN = 'https://box.example';
    const paths = new Set<string>();
    for (const csp of [buildCanvasFrameCsp(ORIGIN, []), buildAppFrameCsp(ORIGIN)]) {
      for (const m of csp.matchAll(/https:\/\/box\.example(\/[^\s;]+\/)/g)) paths.add(`${m[1]}*`);
    }
    expect(paths.size).toBeGreaterThan(0);
    const line =
      read('infra/caddy/shapes/same-origin.caddy').match(/^@server path (.+)$/m)?.[1] ?? '';
    for (const p of paths) expect(line.split(' ')).toContain(p);
  });

  it('compose mounts shapes + conf.d and passes the shape and body-cap env to caddy', () => {
    const compose = read('docker-compose.yml');
    expect(compose).toContain('./infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro');
    expect(compose).toContain('./infra/caddy/shapes:/etc/caddy/shapes:ro');
    expect(compose).toContain('./infra/caddy/conf.d:/etc/caddy/conf.d:ro');
    expect(compose).toContain('MANTLE_CADDY_SHAPE: ${MANTLE_CADDY_SHAPE:-same-origin}');
    expect(compose).toContain('MANTLE_MAX_BODY_SIZE: ${MANTLE_MAX_BODY_SIZE:-1GB}');
  });

  it('the image embeds the Caddyfile and shapes where the updater reads them', () => {
    const docker = read('Dockerfile');
    expect(docker).toContain('COPY infra/caddy/Caddyfile /app/release/Caddyfile');
    expect(docker).toContain('COPY infra/caddy/shapes /app/release/caddy-shapes');
    const updater = read('infra/updater/updater.sh');
    expect(updater).toContain('refresh_caddy');
    expect(updater).toContain('/app/release/caddy-shapes/$shape.caddy');
    expect(updater).toContain('"caddy_refresh":"%s"');
    expect(updater).toContain('--force-recreate');
  });

  it('keeps sign-in codes out of the access log and out of Referer headers (audit B12)', () => {
    const caddy = read('infra/caddy/Caddyfile');
    // The log filters the uri and drops the Referer; the JSON shape stays.
    expect(caddy).toMatch(/format filter \{\s*wrap json/);
    expect(caddy).toContain('request>headers>Referer delete');
    const m = /request>uri regexp "([^"]+)" "([^"]+)"/.exec(caddy);
    expect(m).toBeTruthy();
    // Apply the filter as Caddy does (Go's ReplaceAllString with ${n}).
    const re = new RegExp(m![1]!, 'g');
    const redact = (uri: string) =>
      uri.replace(
        re,
        (_all, a?: string, b?: string, c?: string) => `${a ?? ''}${b ?? ''}${c ?? ''}REDACTED`,
      );
    expect(m![2]).toBe('${1}${2}${3}REDACTED');
    const secret = 'AbCdEfGhJkMnPqRs';
    for (const [uri, want] of [
      [`/client-signin?code=${secret}`, '/client-signin?code=REDACTED'],
      [`/invite?x=1&code=${secret}&y=2`, '/invite?x=1&code=REDACTED&y=2'],
      [`/api/auth/invite/${secret}`, '/api/auth/invite/REDACTED'],
      ['/api/auth/invite/accept', '/api/auth/invite/accept'],
      ['/api/files/files/abc?raw=1', '/api/files/files/abc?raw=1'],
      ['/api/x?barcode=1', '/api/x?barcode=1'],
      // The call token on the signalling URL (calls plan section 11), with
      // the client's other parameters kept.
      [`/livekit/rtc?access_token=${secret}`, '/livekit/rtc?access_token=REDACTED'],
      [
        `/livekit/rtc?protocol=16&access_token=${secret}&join_request=abc`,
        '/livekit/rtc?protocol=16&access_token=REDACTED&join_request=abc',
      ],
      ['/livekit/rtc?my_access_token=1', '/livekit/rtc?my_access_token=1'],
    ] as const) {
      expect(redact(uri), uri).toBe(want);
      expect(redact(uri).includes(secret), uri).toBe(false);
    }
    // No-referrer on the link pages, in the main site and the split vhost.
    const pages = caddy.match(
      /@signin_pages path \/client-signin \/client-signin\/\* \/invite \/invite\/\*/g,
    );
    expect(pages?.length).toBe(2);
    expect(caddy.match(/header @signin_pages >Referrer-Policy no-referrer/g)?.length).toBe(2);
  });

  it('pins HTTPS in the browser (HSTS) on both site blocks, on TLS responses only', () => {
    // Where port 80 is closed at the cloud edge a bare hostname tries plain
    // http first and hangs before the redirect; a browser that has seen the
    // header goes straight to https from then on. Both site blocks send it,
    // only on TLS responses, for a year, this host only.
    const caddy = read('infra/caddy/Caddyfile');
    expect(caddy.match(/^\s*@https protocol https$/gm)?.length).toBe(2);
    const hsts = caddy.match(/^\s*header @https Strict-Transport-Security "([^"]+)"$/gm) ?? [];
    expect(hsts.length).toBe(2);
    for (const line of hsts) {
      const value = /"([^"]+)"/.exec(line)![1]!;
      expect(value).toMatch(/^max-age=\d+$/); // no includeSubDomains, no preload
      expect(Number(/\d+/.exec(value)![0])).toBeGreaterThanOrEqual(31536000);
    }
  });

  it('trusts forwarded headers from the named gateway only, and never a caller X-Forwarded-Host', () => {
    // Behind a cloud gateway that ends TLS, Caddy must
    // keep the gateway's X-Forwarded-For and -Proto, or the app sees http://
    // and one address for all. The list comes from .env; compose never hands
    // Caddy an empty one (a list of no ranges), and its default trusts no
    // caller. A trusted hop passes a caller's X-Forwarded-Host, so both site
    // blocks drop it and Caddy writes the Host the request came on.
    const caddy = read('infra/caddy/Caddyfile');
    expect(caddy).toMatch(
      /^\{\s*servers \{\s*trusted_proxies static \{\$MANTLE_TRUSTED_PROXY_CIDRS:127\.0\.0\.1\/32\}\n/m,
    );
    expect(caddy).toMatch(/^\s*trusted_proxies_strict$/m);
    expect(caddy).not.toContain('private_ranges');
    expect(caddy.match(/^\s*request_header -X-Forwarded-Host$/gm)?.length).toBe(2);
    expect(read('docker-compose.yml')).toContain(
      'MANTLE_TRUSTED_PROXY_CIDRS: ${MANTLE_TRUSTED_PROXY_CIDRS:-127.0.0.1/32}',
    );
  });

  it('routes calls signalling to livekit in both shapes, before the catch-all (calls plan section 4)', () => {
    // The browser connects to wss://<site>/livekit; the prefix is stripped
    // and the WebSocket proxied to the livekit service's internal port.
    // Nothing on 7880 is ever published: compose publishes the four media
    // ports only.
    for (const shape of ['same-origin', 'split']) {
      const body = read(`infra/caddy/shapes/${shape}.caddy`);
      const route = body.indexOf('handle_path /livekit/* {');
      expect(route, shape).toBeGreaterThan(-1);
      expect(body.slice(route)).toMatch(
        /^handle_path \/livekit\/\* \{\s*reverse_proxy livekit:7880\s*\}/,
      );
      expect(route, `${shape}: before the catch-all`).toBeLessThan(body.indexOf('\nhandle {'));
    }
    const compose = read('docker-compose.yml');
    const livekit = compose.slice(
      compose.indexOf('\n  livekit:\n'),
      compose.indexOf('\n  sandboxd:\n'),
    );
    expect(livekit).toContain("profiles: ['calls']");
    expect(livekit).toContain('image: livekit/livekit-server:v1.13.11');
    for (const port of [
      "'7882:7882/udp'",
      "'7881:7881/tcp'",
      "'5349:5349/tcp'",
      "'3478:3478/udp'",
    ]) {
      expect(livekit).toContain(port);
    }
    expect(livekit).not.toMatch(/'7880:/);
    expect(livekit).toContain('./infra/livekit/livekit.yaml:/etc/livekit/livekit.yaml:ro');
    // One certificate pair, not the whole ACME store; the values reach the
    // shell as environment, never as command text.
    expect(livekit).toMatch(
      /acme-v02\.api\.letsencrypt\.org-directory\/\$\{MANTLE_CALLS_HOST[^}]*\}:\/caddy-cert:ro/,
    );
    expect(livekit).not.toContain('caddy/data:/caddy-data');
    expect(livekit).toContain('case "$$MANTLE_CALLS_HOST" in');
    expect(livekit).not.toMatch(/sed[^\n]*\$\{MANTLE_CALLS_HOST/);
    expect(livekit).toContain('mem_limit: 512m');
    // The config is release-owned like the Caddyfile: embedded in the image,
    // refreshed by the updater, and it never carries the secret.
    expect(read('Dockerfile')).toContain(
      'COPY infra/livekit/livekit.yaml /app/release/livekit.yaml',
    );
    const updater = read('infra/updater/updater.sh');
    expect(updater).toContain('refresh_livekit');
    expect(updater).toContain('/app/release/livekit.yaml');
    expect(updater).toMatch(/^SERVICE_PROFILES=".*\bcalls\b.*"$/m);
    expect(updater).toContain('calls) echo mantle_livekit ;;');
    expect(updater).toContain('calls) echo livekit ;;');
    expect(updater).toContain(
      'sandboxes | local-embedder | helpers | calls | documents | sync) : ;;',
    );
    // The calls host must be a name with a certificate: a dotted name, never
    // a bare IP (install.sh holds the same rule).
    expect(updater).toContain('ensure_calls_host()');
    expect(updater).toContain('is not a hostname');
    expect(updater).toContain('has no domain');
    expect(updater).toContain('is an IP address');
    const yaml = read('infra/livekit/livekit.yaml');
    expect(yaml).toContain('port: 7880');
    expect(yaml).toContain('tls_port: 5349');
    expect(yaml).toContain('domain: __MANTLE_CALLS_HOST__');
    // The pair is read where compose mounts it (one directory, /caddy-cert).
    expect(yaml).toContain('cert_file: /caddy-cert/__MANTLE_CALLS_HOST__.crt');
    expect(yaml).toContain('key_file: /caddy-cert/__MANTLE_CALLS_HOST__.key');
    expect(yaml).not.toContain('/caddy-data');
    expect(yaml).toContain('http://web:3000/api/livekit/webhook');
    expect(yaml).not.toMatch(/secret/i);
  });

  it('runs the edge guard only where .env asks for it, on the Caddy version compose pins', () => {
    const compose = read('docker-compose.yml');
    const caddy = read('infra/caddy/Caddyfile');
    const tag = /^TAG=(\S+)$/m.exec(read('infra/edge-guard/TAG'))![1]!;
    const image = /image: (\$\{MANTLE_EDGE_GUARD:\+.*)$/m.exec(compose)![1]!;
    // Unset: the official image by digest. Set: our tag ends in the mode.
    const stock = /\$\{MANTLE_EDGE_GUARD:-(caddy:[^}]+)\}$/.exec(image)![1]!;
    expect(image).toBe(
      `\${MANTLE_EDGE_GUARD:+titanwest/mantle-edge-guard:${tag}-}\${MANTLE_EDGE_GUARD:-${stock}}`,
    );
    expect(stock).toMatch(/@sha256:[0-9a-f]{64}$/);
    // The guard's image is the same Caddy.
    expect(read('infra/edge-guard/Dockerfile')).toContain(`ARG CADDY_IMAGE=${stock}\n`);
    const version = /^caddy:([\d.]+)-/.exec(stock)![1]!;
    expect(read('infra/edge-guard/caddy/go.mod')).toContain(`caddyserver/caddy/v2 v${version}`);
    // A pattern (*), so the official image, which has no such files, loads.
    const off = '{$MANTLE_EDGE_GUARD:off}';
    expect(caddy.split(`import /etc/caddy/guard/${off}/global*.caddy`).length).toBe(2);
    expect(caddy.split(`import /etc/caddy/guard/${off}/site*.caddy`).length).toBe(3);
    expect(compose).toContain('MANTLE_EDGE_GUARD: ${MANTLE_EDGE_GUARD:-off}');
    // Empty would match no folder either, but off is what the import says.
    expect(compose).toContain('MANTLE_EDGE_GUARD_SERVE: ${MANTLE_EDGE_GUARD_SERVE:-off}');
    // The server that only gives out the list runs the same image.
    expect(read('infra/edge-guard/list-server/compose.yml')).toContain(
      `titanwest/mantle-edge-guard:${tag}-on\n`,
    );
  });

  it('the edge guard never blocks in watch, and lets connectors and private addresses by', () => {
    const watch = read('infra/edge-guard/guard/watch/site.caddy');
    const on = read('infra/edge-guard/guard/on/site.caddy');
    expect(on).toMatch(/^crowdsec @edge_guard$/m);
    expect(watch).not.toMatch(/^crowdsec /m);
    expect(read('infra/edge-guard/crowdsec/appsec-configs/watch.yaml')).toContain(
      'default_remediation: allow',
    );
    expect(read('infra/edge-guard/crowdsec/simulation.watch.yaml')).toContain('simulation: true');
    const matcher = (s: string) => /@edge_guard \{[^}]*\}[^}]*\}/.exec(s)![0];
    expect(matcher(watch)).toBe(matcher(on));
    expect(on).toContain('not client_ip private_ranges {$MANTLE_EDGE_GUARD_ALLOW}');
    expect(on).toMatch(/not path \/api\/mcp /);
    const global = read('infra/edge-guard/guard/on/global.caddy');
    expect(global).toBe(read('infra/edge-guard/guard/watch/global.caddy'));
    expect(global).toContain('appsec_fail_open');
    expect(global).toContain('appsec_max_body_bytes 65536');
  });

  it('box-local drop-ins are gitignored (public repo)', () => {
    expect(read('.gitignore')).toContain('infra/caddy/conf.d/*.caddy');
  });
});
