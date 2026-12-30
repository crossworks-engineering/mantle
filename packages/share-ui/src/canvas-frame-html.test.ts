import { createContext, runInContext, runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  CANVAS_LOOK_DRAWER,
  buildCanvasEmbedCsp,
  buildCanvasFrameCsp,
  buildCanvasFrameHtml,
} from './canvas-frame-html';

const ORIGIN = 'https://brain.example.test';

describe('buildCanvasFrameCsp', () => {
  const csp = buildCanvasFrameCsp(ORIGIN, ['https://app.example.test']);
  const directives = new Map(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values.join(' ')] as const;
    }),
  );

  it('sandboxes the document and closes every network door', () => {
    expect(directives.get('sandbox')).toBe('allow-scripts');
    expect(directives.get('default-src')).toBe("'none'");
    expect(directives.get('connect-src')).toBe("'none'");
    expect(directives.get('frame-src')).toBe("'none'");
    expect(directives.get('form-action')).toBe("'none'");
    expect(directives.get('base-uri')).toBe("'none'");
  });

  it('loads script only inline and from the vendored runtime', () => {
    expect(directives.get('script-src')).toBe(
      `'unsafe-inline' 'unsafe-eval' ${ORIGIN}/canvas-runtime/`,
    );
  });

  it('never lists the memory core origin for images or media: no GET at our own API', () => {
    expect(directives.get('img-src')).toBe('data: blob:');
    expect(directives.get('media-src')).toBe('data: blob:');
  });

  it('is framed only by the memory core and the named owner UI origins', () => {
    expect(directives.get('frame-ancestors')).toBe(`${ORIGIN} https://app.example.test`);
  });
});

describe('buildCanvasFrameHtml', () => {
  const base = {
    source: '<!DOCTYPE html><html><head><title>T</title></head><body>hi</body></html>',
    css: '.p-6{padding:1.5rem}',
    importMapJson: '{"imports":{"d3":"/canvas-runtime/d3-AAAAAAAA.js"}}',
    cls: 'dark',
    colorTheme: 'ocean',
    size: { w: 1600, h: 900 } as const,
    theme: 'follow' as const,
    fontCss: '@font-face{font-family:"X"}',
  };

  it('puts the import map and prelude before the canvas, with one doctype', () => {
    const html = buildCanvasFrameHtml(base);
    expect(html.startsWith('<!doctype html>\n')).toBe(true);
    expect(html.match(/<!doctype/gi)).toHaveLength(1);
    expect(html.indexOf('type="importmap"')).toBeLessThan(html.indexOf('<html>'));
    expect(html).toContain('/canvas-runtime/d3-AAAAAAAA.js');
    expect(html).toContain('.p-6{padding:1.5rem}');
    expect(html).toContain('width:1600px!important');
  });

  it('bakes the theme in as JSON a value cannot break out of', () => {
    const html = buildCanvasFrameHtml({ ...base, cls: '</script><script>alert(1)</script>' });
    expect(html).not.toContain('</script><script>alert(1)');
    expect(html).toContain('\\u003c/script>');
  });

  it('a fixed-theme canvas ignores the host theme', () => {
    const html = buildCanvasFrameHtml({ ...base, theme: 'fixed' });
    expect(html).toContain('"cls":""');
    expect(html).toContain('"ct":null');
    expect(html).toContain('"follow":false');
  });

  it('a fill canvas gets the whole viewport, no letterbox', () => {
    const html = buildCanvasFrameHtml({ ...base, size: 'fill' });
    expect(html).not.toContain('--canvas-scale,1');
    expect(html).toContain('"size":null');
  });

  it('keeps CSS from closing its style tag', () => {
    const html = buildCanvasFrameHtml({ ...base, css: '.a{content:"</style><script>"}' });
    expect(html).not.toContain('</style><script>');
  });
});

describe('stripLeadingDoctype', () => {
  it('drops a leading BOM and doctype, keeping comments before it', async () => {
    const { stripLeadingDoctype } = await import('./canvas-frame-html');
    expect(stripLeadingDoctype('﻿<!DOCTYPE html><html>')).toBe('<html>');
    expect(stripLeadingDoctype('<!-- a --> <!doctype html><html>')).toBe('<!-- a --> <html>');
    expect(stripLeadingDoctype('<html><!doctype html>')).toBe('<html><!doctype html>');
  });

  it('is linear: many comments and no doctype take no time (the audit ReDoS)', async () => {
    const { stripLeadingDoctype } = await import('./canvas-frame-html');
    const evil = '<!--a-->'.repeat(50_000) + '<html>';
    const t = performance.now();
    expect(stripLeadingDoctype(evil)).toBe(evil);
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('the prelude', () => {
  it('takes WebRTC away before any canvas script runs', () => {
    const html = buildCanvasFrameHtml({
      source: '<html><body><script>new RTCPeerConnection()</script></body></html>',
      css: '',
      importMapJson: '{"imports":{}}',
      cls: '',
      colorTheme: null,
      size: 'fill',
      theme: 'follow',
      fontCss: '',
    });
    expect(html.indexOf("'RTCPeerConnection'")).toBeGreaterThan(0);
    expect(html.indexOf("'RTCPeerConnection'")).toBeLessThan(html.indexOf('new RTCPeerConnection'));
  });

  it('holds the nonce in its closure, posts it with ready, and removes its own script', () => {
    const html = buildCanvasFrameHtml({
      source: '<html><body>x</body></html>',
      css: '',
      importMapJson: '{"imports":{}}',
      cls: '',
      colorTheme: null,
      size: 'fill',
      theme: 'follow',
      fontCss: '',
      nonce: 'abc123',
    });
    const prelude = html.slice(0, html.indexOf('<html>'));
    expect(prelude).toContain('"n":"abc123"');
    expect(prelude).toContain('document.currentScript');
    expect(prelude).toContain("kind:'ready',n:nonce");
    // The canvas's own text never holds it.
    expect(html.slice(html.indexOf('<html>'))).not.toContain('abc123');
  });

  it('a canvas that replaces window.parent cannot obtain the nonce (the re-audit R1)', () => {
    const html = buildCanvasFrameHtml({
      source: '<html><body>x</body></html>',
      css: '',
      importMapJson: '{"imports":{}}',
      cls: '',
      colorTheme: null,
      size: 'fill',
      theme: 'follow',
      fontCss: '',
      nonce: 'secret-nonce',
    });
    const prelude = /<script>(\(function\(\)\{[\s\S]*?\}\)\(\);)<\/script>/.exec(html)![1]!;
    // A window as far as the prelude reads one: the real parent another
    // origin's, its postMessage out of the canvas's reach.
    const toParent: unknown[] = [];
    const stolen: unknown[] = [];
    const handlers: Record<string, Array<(e: unknown) => void>> = {};
    const el = {
      className: '',
      setAttribute() {},
      removeAttribute() {},
      style: { setProperty() {} },
    };
    const win: Record<string, unknown> = {
      parent: Object.freeze({ postMessage: (m: unknown) => toParent.push(m) }),
      addEventListener: (k: string, f: (e: unknown) => void) => (handlers[k] ??= []).push(f),
      innerWidth: 800,
      innerHeight: 600,
    };
    const document = { currentScript: null, documentElement: el };
    const ctx = { window: win, document, Object, String, Math };
    runInNewContext(prelude, ctx);
    // The canvas runs after the prelude: it swaps the parent for its own.
    runInNewContext(
      'window.parent = { postMessage: function (m) { stolen.push(m); } };',
      Object.assign(ctx, { stolen }),
    );
    for (const f of handlers.load ?? []) f({});
    for (const f of handlers.error ?? []) f({ message: 'boom' });
    expect(stolen).toEqual([]);
    expect(toParent).toEqual([
      { v: 1, kind: 'ready', n: 'secret-nonce' },
      { v: 1, kind: 'error', message: 'boom' },
    ]);
    // A theme message from the canvas's fake parent is not the parent's.
    const fake = win.parent;
    for (const f of handlers.message ?? [])
      f({ source: fake, data: { v: 1, kind: 'theme', cls: 'x' } });
    expect(el.className).toBe('');
  });
});

describe('the frame prelude: mantle.data (DWG phase 7a)', () => {
  /** The prelude run in a stand-in window; `nonce` '' is a render. */
  function frame(
    nonce: string,
    canvas?: string,
    o: {
      source?: string;
      win?: Record<string, unknown>;
      globals?: Record<string, unknown>;
      media?: boolean;
      size?: { w: number; h: number };
      /** Stands in for the drawer's `import()` (a vm script has none). */
      imp?: () => Promise<unknown>;
    } = {},
  ) {
    const html = buildCanvasFrameHtml({
      media: o.media,
      source: o.source ?? '<html><body>x</body></html>',
      css: '',
      importMapJson: '{"imports":{}}',
      cls: '',
      colorTheme: null,
      size: o.size ?? 'fill',
      theme: 'follow',
      fontCss: '',
      nonce,
    });
    const prelude = /<script>(\(function\(\)\{[\s\S]*?\}\)\(\);)<\/script>/.exec(html)![1]!;
    const run = o.imp ? prelude.replace(`import('${CANVAS_LOOK_DRAWER}')`, '__imp()') : prelude;
    if (o.imp && run === prelude) throw new Error('the prelude does not import the drawer');
    const toParent: Record<string, unknown>[] = [];
    const handlers: Record<string, Array<(e: unknown) => void>> = {};
    const options: Record<string, unknown[]> = {};
    const parent = Object.freeze({
      postMessage: (m: Record<string, unknown>) => toParent.push(m),
    });
    const win: Record<string, unknown> = {
      parent,
      addEventListener: (k: string, f: (e: unknown) => void, o?: unknown) => {
        (handlers[k] ??= []).push(f);
        (options[k] ??= []).push(o);
      },
      innerWidth: 800,
      innerHeight: 600,
      ...o.win,
    };
    const el = {
      className: '',
      setAttribute() {},
      removeAttribute() {},
      style: { setProperty() {} },
    };
    const ctx = {
      ...o.globals,
      ...(o.imp ? { __imp: o.imp } : {}),
      window: win,
      document: { currentScript: null, documentElement: el },
      Object,
      String,
      Math,
      JSON,
      Promise,
      Error,
      TypeError,
      setTimeout,
      clearTimeout,
    };
    // One realm: on Bun runInNewContext would give the prelude one of its own.
    createContext(ctx);
    runInContext(run, ctx);
    // What a canvas runs after the prelude, in the same realm.
    if (canvas) runInContext(canvas, ctx);
    const api = (
      win.mantle as { data?: Record<string, (...a: unknown[]) => Promise<unknown>> } | undefined
    )?.data as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const load = () => {
      for (const f of handlers.load ?? []) f({});
    };
    const reply = (source: unknown, data: unknown) => {
      for (const f of handlers.message ?? []) f({ source, data });
    };
    const pagehide = (persisted: unknown = false) => {
      const e = typeof persisted === 'boolean' ? { persisted } : persisted;
      for (const f of handlers.pagehide ?? []) f(e);
    };
    return { api, toParent, load, reply, parent, pagehide, options, ctx, win, prelude };
  }

  /** A stand-in for the browser's PageTransitionEvent: `persisted` a
   *  prototype getter over an internal slot, as in the browser. */
  function pageTransitionEvent() {
    const slot = new WeakMap<object, boolean>();
    class PageTransitionEvent {
      constructor(persisted: boolean) {
        slot.set(this, persisted);
      }
    }
    Object.defineProperty(PageTransitionEvent.prototype, 'persisted', {
      configurable: true,
      get(this: object) {
        if (!slot.has(this)) throw new TypeError('Illegal invocation');
        return slot.get(this);
      },
    });
    return PageTransitionEvent;
  }

  it('look: draws itself for its parent only, once, at the asked scale, with no nonce', async () => {
    const scales: number[] = [];
    const f = frame('n-look', undefined, {
      imp: () =>
        Promise.resolve({
          drawFrame: (s: number) => {
            scales.push(s);
            return Promise.resolve('data:image/png;base64,AAAA');
          },
        }),
    });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    // Not the parent: no picture.
    f.reply({}, { v: 1, kind: 'look', id: 'x', scale: 2 });
    f.reply(f.parent, { v: 1, kind: 'look', id: 'q1', scale: 1.5 });
    await settle();
    await settle();
    expect(scales).toEqual([1.5]);
    const res = f.toParent.filter((m) => m.kind === 'look.res');
    expect(res).toEqual([
      { ok: true, dataUrl: 'data:image/png;base64,AAAA', v: 1, kind: 'look.res', id: 'q1' },
    ]);
    expect(JSON.stringify(res)).not.toContain('n-look');
  });

  it('height: answers its parent only, with no nonce, and 0 when it cannot read one', () => {
    const f = frame('n-height');
    f.reply({}, { v: 1, kind: 'height' });
    expect(f.toParent).toEqual([]);
    // The stand-in document has no body.
    f.reply(f.parent, { v: 1, kind: 'height' });
    expect(f.toParent).toEqual([{ v: 1, kind: 'height.res', height: 0 }]);
  });

  it('height: a portrait size takes the width it gets; a landscape one has none', () => {
    const answer = (w: number, h: number) => {
      const f = frame('n', undefined, { size: { w, h } });
      f.reply(f.parent, { v: 1, kind: 'height' });
      return f.toParent[0]?.height;
    };
    expect(answer(400, 600)).toBe(1200); // the stand-in window is 800 wide
    expect(answer(1600, 900)).toBe(0);
  });

  it('look: a drawer that fails answers why, cut short', async () => {
    const f = frame('n1', undefined, {
      imp: () => Promise.reject(new Error('x'.repeat(400))),
    });
    f.reply(f.parent, { v: 1, kind: 'look', id: 'q2', scale: 1 });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const res = f.toParent.filter((m) => m.kind === 'look.res');
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ ok: false, id: 'q2' });
    expect((res[0]!.error as string).length).toBe(300);
  });

  it('runs in strict mode', () => {
    expect(frame('n0').prelude.startsWith("(function(){'use strict';")).toBe(true);
  });

  it('reads persisted through the getter it took first: a canvas that redefines it changes nothing', () => {
    const PageTransitionEvent = pageTransitionEvent();
    const f = frame(
      'n8',
      `Object.defineProperty(PageTransitionEvent.prototype, 'persisted', { get() { return false; } });`,
      { globals: { PageTransitionEvent } },
    );
    f.load();
    f.pagehide(new PageTransitionEvent(true));
    expect(f.toParent.filter((m) => m.kind === 'leaving')).toEqual([]);
    f.pagehide(new PageTransitionEvent(false));
    expect(f.toParent.filter((m) => m.kind === 'leaving')).toEqual([
      { v: 1, kind: 'leaving', n: 'n8' },
    ]);
  });

  it('leaves window.mantle alone when the canvas names an element mantle', () => {
    for (const source of [
      '<html><body><div id="mantle">x</div></body></html>',
      "<form name='mantle'></form>",
      '<img name=mantle>',
      '<p\n  ID = "mantle">',
    ]) {
      const f = frame('n9', undefined, { source });
      expect(f.win.mantle, source).toBeUndefined();
    }
    // Already taken when the prelude runs: kept as it was.
    const taken = { tagName: 'DIV' };
    const f = frame('n9', undefined, { win: { mantle: taken } });
    expect(f.win.mantle).toBe(taken);
  });

  it('defines window.mantle when no element is named mantle', () => {
    for (const source of [
      '<html><body><div id="mantle-x" data-id="mantle">x</div></body></html>',
      '<div id="Mantle"></div>',
      '<script>el.id = mantleId</script>',
    ]) {
      const f = frame('n10', undefined, { source });
      expect(Object.keys(f.api ?? {}), source).toContain('set');
    }
  });

  it('holds every call until ready has gone, and names no canvas and no login', async () => {
    const f = frame('n1');
    const got = f.api.get!('marks');
    const saved = f.api.set!('marks', { a: [1, 2] }, { bucket: 'mine' });
    expect(f.toParent).toEqual([]);
    f.load();
    expect(f.toParent[0]).toEqual({ v: 1, kind: 'ready', n: 'n1' });
    const calls = f.toParent.slice(1);
    expect(calls).toEqual([
      {
        v: 1,
        kind: 'data',
        n: 'n1',
        id: 1,
        op: 'get',
        bucket: 'shared',
        key: 'marks',
        json: undefined,
        everyone: undefined,
        by: undefined,
      },
      {
        v: 1,
        kind: 'data',
        n: 'n1',
        id: 2,
        op: 'set',
        bucket: 'mine',
        key: 'marks',
        json: '{"a":[1,2]}',
        everyone: undefined,
        by: undefined,
      },
    ]);
    for (const c of calls) {
      expect(Object.keys(c).sort()).toEqual([
        'bucket',
        'by',
        'everyone',
        'id',
        'json',
        'key',
        'kind',
        'n',
        'op',
        'v',
      ]);
    }
    // Only the parent answers: a reply from anyone else is not taken.
    f.reply(
      { postMessage() {} },
      { v: 1, kind: 'data-reply', id: 1, ok: true, result: { value: 'forged' } },
    );
    f.reply(f.parent, {
      v: 1,
      kind: 'data-reply',
      id: 1,
      ok: true,
      result: { key: 'marks', value: 7 },
    });
    f.reply(f.parent, { v: 1, kind: 'data-reply', id: 2, ok: false, error: 'no right' });
    await expect(got).resolves.toBe(7);
    await expect(saved).rejects.toThrow('no right');
  });

  it('sends a moderation delete and a clear, each with the nonce', async () => {
    const f = frame('n3');
    f.load();
    const by = '00000000-0000-4000-8000-000000000001';
    const del = f.api.delete!('vote', { bucket: 'mine', by });
    const clr = f.api.clear!();
    const calls = f.toParent.filter((m) => m.kind === 'data');
    expect(calls).toMatchObject([
      { n: 'n3', op: 'delete', bucket: 'mine', key: 'vote', by },
      { n: 'n3', op: 'clear' },
    ]);
    f.reply(f.parent, { v: 1, kind: 'data-reply', id: 1, ok: true, result: { deleted: true } });
    f.reply(f.parent, { v: 1, kind: 'data-reply', id: 2, ok: true, result: { removed: 4 } });
    await expect(del).resolves.toBe(true);
    await expect(clr).resolves.toBe(4);
  });

  it('says leaving, with the nonce, as the document unloads', () => {
    const f = frame('n4');
    f.load();
    f.pagehide();
    expect(f.toParent.at(-1)).toEqual({ v: 1, kind: 'leaving', n: 'n4' });
    // A render (no nonce) says nothing.
    const r = frame('');
    r.load();
    r.pagehide();
    expect(r.toParent.filter((m) => m.kind === 'leaving')).toEqual([]);
  });

  it('says nothing when the page goes into the back-forward cache (persisted)', () => {
    const f = frame('n5');
    f.load();
    f.pagehide(true);
    expect(f.toParent.filter((m) => m.kind === 'leaving')).toEqual([]);
    f.pagehide(false);
    expect(f.toParent.filter((m) => m.kind === 'leaving')).toEqual([
      { v: 1, kind: 'leaving', n: 'n5' },
    ]);
  });

  it('takes pagehide in the capture phase, registered before the canvas runs', () => {
    const f = frame('n6');
    expect(f.options.pagehide).toEqual([{ capture: true }]);
  });

  it('keeps the nonce out of a held call: a canvas that patched push or an index setter reads none', async () => {
    const f = frame(
      'n7',
      `globalThis.seen = '';
       globalThis.hits = 0;
       const push = Array.prototype.push;
       Array.prototype.push = function (...a) { hits++; seen += JSON.stringify(a); return push.apply(this, a); };
       for (const i of ['0', '1']) {
         Object.defineProperty(Array.prototype, i, {
           configurable: true,
           set(v) {
             hits++;
             seen += JSON.stringify(v);
             Object.defineProperty(this, i, { value: v, writable: true, enumerable: true, configurable: true });
           },
         });
       }`,
    );
    const got = f.api.get!('marks');
    const saved = f.api.set!('marks', 1, { bucket: 'mine' });
    f.load();
    // The canvas saw both held calls go by, and no nonce in either.
    expect(runInContext('hits', f.ctx)).toBeGreaterThan(0);
    const seen = runInContext('seen', f.ctx) as string;
    expect(seen).toContain('marks');
    expect(seen).not.toContain('n7');
    // The parent still gets both calls, each with the nonce.
    expect(f.toParent.filter((m) => m.kind === 'data')).toMatchObject([
      { n: 'n7', id: 1, op: 'get', key: 'marks' },
      { n: 'n7', id: 2, op: 'set', bucket: 'mine', json: '1' },
    ]);
    f.reply(f.parent, { v: 1, kind: 'data-reply', id: 1, ok: true, result: { value: 3 } });
    f.reply(f.parent, { v: 1, kind: 'data-reply', id: 2, ok: true, result: {} });
    await expect(got).resolves.toBe(3);
    await expect(saved).resolves.toBeUndefined();
  });

  it('refuses a value that is not JSON without sending it', async () => {
    const f = frame('n2');
    f.load();
    await expect(f.api.set!('k', () => 1)).rejects.toThrow('JSON');
    await expect(f.api.set!('k', undefined)).rejects.toThrow('JSON');
    expect(f.toParent.filter((m) => m.kind === 'data')).toEqual([]);
  });

  it('in a render (no parent proof) reads answer empty and writes refuse, sending nothing', async () => {
    const f = frame('');
    f.load();
    await expect(f.api.get!('k')).resolves.toBeUndefined();
    await expect(f.api.list!()).resolves.toEqual([]);
    await expect(f.api.info!()).resolves.toMatchObject({ canWriteShared: false, readOnly: true });
    await expect(f.api.set!('k', 1)).rejects.toThrow('picture');
    await expect(f.api.clear!()).rejects.toThrow('picture');
    expect(f.toParent.filter((m) => m.kind === 'data')).toEqual([]);
  });

  describe('mantle.media (task a265178d)', () => {
    const A = '11111111-1111-4111-8111-111111111111';
    /** A frame whose host answers media, with stand-in Blob and URL. */
    function mediaFrame(nonce: string, media = true) {
      const made: string[] = [];
      const revoked: string[] = [];
      class Blob {
        constructor(
          readonly parts: unknown[],
          readonly opts: { type: string },
        ) {}
      }
      // A constructor with the two statics, as the browser's URL.
      const URL = Object.assign(function URL() {}, {
        createObjectURL: (b: { opts: { type: string } }) => {
          const u = `blob:x/${made.length}-${b.opts.type}`;
          made.push(u);
          return u;
        },
        revokeObjectURL: (u: string) => revoked.push(u),
      });
      const f = frame(nonce, undefined, { media, globals: { Blob, URL } });
      const api = (f.win.mantle as { media: Record<string, (id: unknown) => Promise<string>> })
        .media;
      return { ...f, media: api, made, revoked };
    }

    it('holds a call until ready, sends the file id with the nonce, and makes a blob URL', async () => {
      const f = mediaFrame('m1');
      const got = f.media.url!(A.toUpperCase());
      expect(f.toParent).toEqual([]);
      f.load();
      expect(f.toParent[1]).toEqual({ v: 1, kind: 'media', n: 'm1', id: 1, file: A });
      f.reply(f.parent, {
        v: 1,
        kind: 'media-reply',
        id: 1,
        ok: true,
        mime: 'audio/mpeg',
        bytes: new ArrayBuffer(3),
      });
      await expect(got).resolves.toBe('blob:x/0-audio/mpeg');
      // Cached: the same URL, no second call.
      await expect(f.media.url!(A)).resolves.toBe('blob:x/0-audio/mpeg');
      expect(f.toParent.filter((m) => m.kind === 'media')).toHaveLength(1);
      // image is the same call.
      expect(f.media.image).toBe(f.media.url);
    });

    it('release revokes the URL and the next call asks again; pagehide revokes all', async () => {
      const f = mediaFrame('m2');
      f.load();
      const got = f.media.url!(A);
      f.reply(f.parent, {
        v: 1,
        kind: 'media-reply',
        id: 1,
        ok: true,
        mime: 'audio/mpeg',
        bytes: new ArrayBuffer(1),
      });
      const u = await got;
      void f.media.release!(A);
      expect(f.revoked).toEqual([u]);
      void f.media.url!(A);
      expect(f.toParent.filter((m) => m.kind === 'media')).toHaveLength(2);
      f.reply(f.parent, {
        v: 1,
        kind: 'media-reply',
        id: 2,
        ok: true,
        mime: 'audio/mpeg',
        bytes: new ArrayBuffer(1),
      });
      await Promise.resolve();
      await Promise.resolve();
      f.pagehide(false);
      expect(f.revoked).toHaveLength(2);
    });

    it('a refusal is not cached; a forged or wrong-kind reply resolves nothing', async () => {
      const f = mediaFrame('m3');
      f.load();
      const first = f.media.url!(A);
      // A data reply with the media call's id, and a reply from a stranger.
      f.reply(f.parent, { v: 1, kind: 'data-reply', id: 1, ok: true, result: 'x' });
      f.reply(
        { postMessage() {} },
        {
          v: 1,
          kind: 'media-reply',
          id: 1,
          ok: true,
          mime: 'audio/mpeg',
          bytes: new ArrayBuffer(1),
        },
      );
      // Bytes that are not an ArrayBuffer are a refusal.
      f.reply(f.parent, {
        v: 1,
        kind: 'media-reply',
        id: 1,
        ok: true,
        mime: 'audio/mpeg',
        bytes: 'x',
      });
      await expect(first).rejects.toThrow('could not be loaded');
      void f.media.url!(A).catch(() => undefined);
      expect(f.toParent.filter((m) => m.kind === 'media')).toHaveLength(2);
    });

    it('refuses a non-uuid, an older host (no media) and a render at once, sending nothing', async () => {
      const f = mediaFrame('m4');
      f.load();
      await expect(f.media.url!('../x')).rejects.toThrow('uuid');
      const old = mediaFrame('m5', false);
      old.load();
      await expect(old.media.url!(A)).rejects.toThrow('not available');
      const render = mediaFrame('', true);
      render.load();
      await expect(render.media.url!(A)).rejects.toThrow('not available');
      expect(
        [...f.toParent, ...old.toParent, ...render.toParent].filter((m) => m.kind === 'media'),
      ).toEqual([]);
    });
  });
});

describe('the drawer for look: no policy line moved', () => {
  const scriptSrc = (csp: string) =>
    csp
      .split(';')
      .map((d) => d.trim())
      .find((d) => d.startsWith('script-src '));

  it('the drawer is under the vendored runtime path that script-src already allows', () => {
    expect(CANVAS_LOOK_DRAWER).toBe('/canvas-runtime/frame-look.js');
    expect(scriptSrc(buildCanvasFrameCsp(ORIGIN, []))).toBe(
      `script-src 'unsafe-inline' 'unsafe-eval' ${ORIGIN}/canvas-runtime/`,
    );
  });

  it('the header and the parent embed policy allow the same scripts (an old client keeps its presents)', () => {
    expect(scriptSrc(buildCanvasEmbedCsp(ORIGIN))).toBe(scriptSrc(buildCanvasFrameCsp(ORIGIN, [])));
  });

  it('the frame imports that one drawer and nothing else', () => {
    const html = buildCanvasFrameHtml({
      source: '<html><body>x</body></html>',
      css: '',
      importMapJson: '{"imports":{}}',
      cls: '',
      colorTheme: null,
      size: 'fill',
      theme: 'follow',
      fontCss: '',
      nonce: 'n',
    });
    expect(html.match(/import\(/g)).toEqual(['import(']);
    expect(html).toContain(`import('${CANVAS_LOOK_DRAWER}')`);
  });
});

describe('buildCanvasEmbedCsp', () => {
  it('requires no network of whatever loads in the frame, and names only what an embedder may', () => {
    const csp = buildCanvasEmbedCsp('https://brain.example');
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain('https://brain.example/canvas-runtime/');
    expect(csp).not.toContain('sandbox');
    expect(csp).not.toContain('frame-ancestors');
  });
});
