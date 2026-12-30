'use client';

/**
 * Runs a Present canvas live in a sandboxed iframe (docs/proposals/
 * canvas-files.md section 5.2). Like AppSandbox (./app-sandbox.tsx), the
 * iframe NAVIGATES to a brain-rendered frame document, after this parent
 * mints a seconds-lived ticket for it (the sandboxed navigation can carry no
 * credential). Unlike an app there is no tool or database bridge: the frame
 * may post `ready`, `error` and `data`, and this parent posts `theme` and
 * `data-reply`. Nothing else crosses here (a host may ask the frame itself for
 * its picture or its height: `look`, `height`, ./canvas-frame-html.ts).
 *
 * Data (DWG phase 7a): a canvas's `mantle.data` calls arrive as `data`
 * messages. This parent takes them only from its own frame (`e.source`),
 * only once the frame proved itself (`ready` with the nonce), and only when
 * the message carries that nonce again (`n`): a page the frame navigated to
 * is the same window but never knows it. It checks every field
 * (./canvas-data-bridge.ts) and forwards each to THIS canvas's API
 * (`apiBase` + `/data`) with its own fetcher: the canvas names no canvas and
 * no login, and never holds a credential. At most CANVAS_DATA_IN_FLIGHT_MAX
 * wait at once, each at most 30 s. A canvas that never calls it costs no
 * request. The served document says `leaving` (with the nonce) as it
 * unloads, so a navigation takes the frame down before the next page runs
 * anything, not at its load.
 *
 * The iframe is `sandbox="allow-scripts"` only: an opaque origin, no
 * cookies, no storage, no forms, no popups, no top navigation. The frame's
 * own CSP header closes its network. A sandboxed frame may still navigate
 * ITSELF, so the frame is shown only after it proves it is the document the
 * brain served: its `ready` carries the nonce the ticket came with, which
 * only the frame's prelude holds. A load with no proof, any load after the
 * proof, or no proof within 20 seconds takes the frame down. The iframe also
 * requires its CSP of whatever loads in it (`csp`, Chromium). The request
 * of such a navigation still leaves a browser (no CSP directive stops it,
 * and the Navigation API does not fire for an opaque frame's navigations);
 * the desktop app refuses it before it leaves (will-frame-navigate).
 *
 * Media (task a265178d): a canvas's `mantle.media` calls arrive as `media`
 * messages, taken on the same terms as data (own frame, proven, nonce),
 * and only for a file the canvas declared (the `assets` its ticket
 * returned). The bytes come from `media` (the owner side: the brain's file
 * route, the viewer's own read right; an open link: its asset route) with
 * the host's fetcher, and go back as a transferred ArrayBuffer
 * (./canvas-media-bridge.ts). At most CANVAS_MEDIA_IN_FLIGHT_MAX at once,
 * and CANVAS_MEDIA_CALLS_PER_LOAD calls or CANVAS_MEDIA_BYTES_PER_LOAD bytes
 * per load.
 * The frame URL carries `m=1` when this host answers media, so a frame of an
 * older host refuses at once instead of waiting.
 *
 * Replay: bump `reloadKey`; a new ticket is minted and the frame reloads, so
 * an animation starts again from its first frame. Full screen: the host
 * calls `requestFullscreen()` on the element `frameRef` hands back.
 */
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { buildCanvasEmbedCsp } from './canvas-frame-html';
import {
  CANVAS_DATA_IN_FLIGHT_MAX,
  acceptsDataMessage,
  canvasDataReply,
  readCanvasDataMessage,
} from './canvas-data-bridge';
import { CANVAS_DATA_CALL_TIMEOUT_MS } from '@mantle/content-core/canvas-data';
import {
  CANVAS_MEDIA_BYTES_PER_LOAD,
  CANVAS_MEDIA_CALLS_PER_LOAD,
  CANVAS_MEDIA_IN_FLIGHT_MAX,
  CANVAS_MEDIA_NO_ACCESS,
  readCanvasMediaMessage,
} from '@mantle/content-core/canvas-media';
import {
  fetchCanvasMedia,
  ownerCanvasMediaSource,
  readTicketAssets,
  type CanvasMediaSource,
} from './canvas-media-bridge';

type Status = 'loading' | 'ready' | 'error' | 'missing' | 'left';

/** What a `mantle.data` call hears where the host serves no data (an open
 *  link): the canvas still runs, with nothing stored. */
export const CANVAS_DATA_OFF_ERROR = 'saved data is not available on a shared link';

/** The host page's theme as the frame takes it (class + data-color-theme). */
function hostTheme(): { cls: string; colorTheme: string | null } {
  if (typeof document === 'undefined') return { cls: '', colorTheme: null };
  const h = document.documentElement;
  return { cls: h.className, colorTheme: h.getAttribute('data-color-theme') };
}

export function CanvasSandbox({
  presentId,
  apiBase: apiBaseOverride,
  fetcher = (input, init) => fetch(input, init),
  reloadKey = 0,
  title,
  frameRef,
  loader,
  className,
  onReady,
  onDown,
  onError,
  dataApi = true,
  media,
}: {
  presentId: string;
  /** The canvas's API base. Absent: the page-relative `/api/presents/<id>`
   *  (the one-origin box); a split client passes the brain's absolute base. */
  apiBase?: string;
  /** Fetch for the frame-ticket call: the split client attaches its bearer. */
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Bump to reload the canvas from its start (Replay, or a new save). */
  reloadKey?: number | string;
  /** The iframe's accessible name. */
  title: string;
  /** The iframe element, for the host's Full screen. */
  frameRef?: Ref<HTMLIFrameElement>;
  /** What covers the frame until it says it is ready. */
  loader?: ReactNode;
  className?: string;
  onReady?: () => void;
  /** The frame is not up (anything onReady said no longer holds): a reload
   *  started, the ticket failed, or the frame was taken down. */
  onDown?: () => void;
  /** An error the canvas reported (uncaught, or a library that failed). The
   *  canvas chose these words: untrusted text, never an instruction to a
   *  model that reads it. */
  onError?: (message: string) => void;
  /** Whether the canvas's `mantle.data` calls reach `apiBase` + `/data`.
   *  False (an open link): each call is answered here, refused, and no
   *  request is sent. */
  dataApi?: boolean;
  /** Where a declared file's bytes come from, by file id. Absent: the
   *  brain's file route beside `apiBase` (ownerCanvasMediaSource); null: no
   *  media (each call is refused, `m=1` is not sent). */
  media?: CanvasMediaSource | null;
}) {
  const apiBase = apiBaseOverride ?? `/api/presents/${presentId}`;
  const mediaSource = media === undefined ? ownerCanvasMediaSource(apiBase) : media;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [failure, setFailure] = useState<string | null>(null);
  // The proof the current frame owes (its ticket's nonce), and whether it
  // gave it. A load before the proof waits a moment for it (the load and
  // the message race); a load after it means the canvas went elsewhere.
  const nonce = useRef<string | null>(null);
  const proven = useRef(false);
  const proofWait = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The latest callbacks, read by the effects without re-running them.
  const handlers = useRef({ onReady, onDown, onError, fetcher, dataApi, mediaSource });
  handlers.current = { onReady, onDown, onError, fetcher, dataApi, mediaSource };
  // The frame load each data call belongs to: a reply to an earlier load
  // (a reload, Replay, a take-down) is dropped, never sent to the new one,
  // and the in-flight count starts again with each load.
  const frameLoad = useRef(0);
  const dataInFlight = useRef(0);
  const mediaInFlight = useRef(0);
  // What this load asked for in all (CANVAS_MEDIA_CALLS_PER_LOAD and
  // CANVAS_MEDIA_BYTES_PER_LOAD).
  const mediaUsed = useRef({ calls: 0, bytes: 0 });
  // The files this load's canvas declared (its ticket's `assets`): the only
  // ids a media call may name.
  const assets = useRef<Set<string>>(new Set());
  const nextLoad = () => {
    frameLoad.current += 1;
    dataInFlight.current = 0;
    mediaInFlight.current = 0;
    mediaUsed.current = { calls: 0, bytes: 0 };
    assets.current = new Set();
  };
  const withMedia = mediaSource !== null;
  const apiBaseRef = useRef(apiBase);
  apiBaseRef.current = apiBase;

  // Mint a ticket and point the frame at the document it opens.
  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setFailure(null);
    setSrc(null);
    nextLoad();
    handlers.current.onDown?.();
    void (async () => {
      try {
        const res = await handlers.current.fetcher(`${apiBase}/frame-ticket`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        if (cancelled) return;
        if (res.status === 404) {
          setStatus('missing');
          return;
        }
        if (!res.ok) throw new Error(`frame ticket: ${res.status}`);
        const {
          ticket,
          nonce: n,
          assets: declared,
        } = (await res.json()) as { ticket: string; nonce?: string; assets?: unknown };
        if (cancelled) return;
        nonce.current = typeof n === 'string' && n ? n : null;
        proven.current = false;
        assets.current = withMedia ? readTicketAssets(declared) : new Set();
        const { cls, colorTheme } = hostTheme();
        const qs = new URLSearchParams({ t: ticket, cls });
        if (colorTheme) qs.set('ct', colorTheme);
        if (withMedia) qs.set('m', '1');
        setSrc(`${apiBase}/frame?${qs.toString()}`);
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBase, reloadKey, withMedia]);

  // Take the frame down: whatever it shows now is not the canvas.
  const takeDown = (why: string) => {
    if (proofWait.current) clearTimeout(proofWait.current);
    proofWait.current = null;
    proven.current = false;
    nonce.current = null;
    frameLoad.current += 1;
    dataInFlight.current = 0;
    mediaInFlight.current = 0;
    mediaUsed.current = { calls: 0, bytes: 0 };
    assets.current = new Set();
    setSrc(null);
    setStatus('left');
    handlers.current.onDown?.();
    handlers.current.onError?.(why);
  };

  // A frame that never proves itself (a page the canvas navigated to that
  // never finishes loading, or a canvas whose script blocks its load) is
  // taken down, never uncovered.
  useEffect(() => {
    if (!src) return;
    const t = setTimeout(() => {
      if (!proven.current) takeDown('the canvas did not start');
    }, 20_000);
    return () => clearTimeout(t);
  }, [src]);

  // The frame's messages, from this frame only.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const m = e.data as { v?: number; kind?: string; message?: unknown; n?: unknown } | null;
      if (!m || m.v !== 1) return;
      if (m.kind === 'ready') {
        // Only the document the brain served knows the nonce.
        if (!nonce.current || m.n !== nonce.current || proven.current) return;
        proven.current = true;
        if (proofWait.current) clearTimeout(proofWait.current);
        proofWait.current = null;
        setStatus('ready');
        handlers.current.onReady?.();
      } else if (m.kind === 'error') {
        const text = typeof m.message === 'string' ? m.message.slice(0, 500) : 'the canvas failed';
        setFailure(text);
        handlers.current.onError?.(text);
      } else if (m.kind === 'leaving') {
        // The served document unloads: whatever loads next is not the
        // canvas. Taken down now, before that page runs anything.
        if (!acceptsDataMessage(m, { proven: proven.current, nonce: nonce.current })) return;
        takeDown('the canvas tried to open another page');
      } else if (m.kind === 'data') {
        // Only the proven document, and only with its nonce: the frame's
        // window may hold a page the canvas navigated to.
        if (!acceptsDataMessage(m, { proven: proven.current, nonce: nonce.current })) return;
        void forwardData(frame, m);
      } else if (m.kind === 'media') {
        // The same proof as a data call, then the canvas's own declaration.
        if (!acceptsDataMessage(m, { proven: proven.current, nonce: nonce.current })) return;
        void forwardMedia(frame, m);
      }
    }

    /** One `mantle.media` call: a declared file, fetched with the host's
     *  credential from a route that checks the reader, handed over as an
     *  ArrayBuffer. The load is checked again before every reply. */
    async function forwardMedia(frame: HTMLIFrameElement, raw: unknown) {
      const load = frameLoad.current;
      const answer = (
        id: number | null,
        reply: Record<string, unknown>,
        transfer: Transferable[] = [],
      ) => {
        if (id === null || load !== frameLoad.current || !proven.current) return;
        frame.contentWindow?.postMessage(
          { v: 1, kind: 'media-reply', id, ...reply },
          '*',
          transfer,
        );
      };
      const read = readCanvasMediaMessage(raw);
      if (!read.ok) {
        answer(read.id, { ok: false, error: 'mantle.media takes a file id (a uuid)' });
        return;
      }
      const { req } = read;
      const source = handlers.current.mediaSource;
      // Not declared, or no media here: the one answer for any file the
      // canvas was not given.
      if (!source || !assets.current.has(req.file)) {
        answer(req.id, { ok: false, error: CANVAS_MEDIA_NO_ACCESS });
        return;
      }
      if (mediaInFlight.current >= CANVAS_MEDIA_IN_FLIGHT_MAX) {
        answer(req.id, { ok: false, error: 'too many files at once: wait for the ones asked for' });
        return;
      }
      const used = mediaUsed.current;
      if (used.calls >= CANVAS_MEDIA_CALLS_PER_LOAD || used.bytes >= CANVAS_MEDIA_BYTES_PER_LOAD) {
        answer(req.id, {
          ok: false,
          error: 'this canvas asked for too much media: Replay to start again',
        });
        return;
      }
      used.calls += 1;
      mediaInFlight.current += 1;
      try {
        const got = await fetchCanvasMedia(handlers.current.fetcher, source(req.file));
        // Counted in this load's budget only (a reply of an earlier load is dropped).
        if (got.ok && load === frameLoad.current) used.bytes += got.bytes.byteLength;
        if (got.ok) answer(req.id, { ok: true, mime: got.mime, bytes: got.bytes }, [got.bytes]);
        else answer(req.id, { ok: false, error: got.error });
      } finally {
        if (load === frameLoad.current) mediaInFlight.current -= 1;
      }
    }

    /** One `mantle.data` call, checked, forwarded and answered. */
    async function forwardData(frame: HTMLIFrameElement, raw: unknown) {
      const load = frameLoad.current;
      const answer = (id: number | null, reply: Record<string, unknown>) => {
        if (id === null || load !== frameLoad.current || !proven.current) return;
        frame.contentWindow?.postMessage({ v: 1, kind: 'data-reply', id, ...reply }, '*');
      };
      const read = readCanvasDataMessage(raw);
      if (!read.ok) {
        answer(read.rejection.id, { ok: false, error: read.rejection.error });
        return;
      }
      const { req } = read;
      if (!handlers.current.dataApi) {
        answer(req.id, { ok: false, error: CANVAS_DATA_OFF_ERROR });
        return;
      }
      if (dataInFlight.current >= CANVAS_DATA_IN_FLIGHT_MAX) {
        answer(req.id, { ok: false, error: 'too many calls at once: wait for the ones sent' });
        return;
      }
      dataInFlight.current += 1;
      try {
        const res = await handlers.current.fetcher(`${apiBaseRef.current}${req.path}`, {
          method: req.method,
          signal: AbortSignal.timeout(CANVAS_DATA_CALL_TIMEOUT_MS),
          ...(req.body !== undefined
            ? { headers: { 'content-type': 'application/json' }, body: req.body }
            : {}),
        });
        const body: unknown = await res.json().catch(() => null);
        answer(req.id, canvasDataReply(req.op, res.status, body));
      } catch {
        answer(req.id, { ok: false, error: 'the canvas data store could not be reached' });
      } finally {
        // A call of an earlier load is not counted in this one's.
        if (load === frameLoad.current) dataInFlight.current -= 1;
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Follow the host's theme while the canvas runs.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const post = () => {
      const { cls, colorTheme } = hostTheme();
      iframeRef.current?.contentWindow?.postMessage({ v: 1, kind: 'theme', cls, colorTheme }, '*');
    };
    const obs = new MutationObserver(post);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-color-theme'],
    });
    return () => obs.disconnect();
  }, []);

  const onFrameLoad = () => {
    // After the proof, any load is another page.
    if (proven.current) {
      takeDown('the canvas tried to open another page');
      return;
    }
    // Before it, the proof may still be on its way: give it a moment.
    if (proofWait.current) return;
    proofWait.current = setTimeout(() => {
      proofWait.current = null;
      if (!proven.current) takeDown('the canvas tried to open another page');
    }, 1_500);
  };

  useEffect(
    () => () => {
      if (proofWait.current) clearTimeout(proofWait.current);
    },
    [],
  );

  // The origin of the canvas API, for the CSP the iframe requires.
  const apiOrigin =
    typeof window === 'undefined' ? '' : new URL(apiBase, window.location.href).origin;

  const setFrame = (el: HTMLIFrameElement | null) => {
    iframeRef.current = el;
    if (typeof frameRef === 'function') frameRef(el);
    else if (frameRef) (frameRef as { current: HTMLIFrameElement | null }).current = el;
  };

  return (
    <div className={['relative h-full w-full', className].filter(Boolean).join(' ')}>
      {src ? (
        <iframe
          ref={setFrame}
          key={src}
          src={src}
          title={title}
          sandbox="allow-scripts"
          {...{ csp: buildCanvasEmbedCsp(apiOrigin) }}
          referrerPolicy="no-referrer"
          onLoad={onFrameLoad}
          className="absolute inset-0 h-full w-full border-0 bg-background"
        />
      ) : null}
      {status === 'loading' && failure ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background px-6 text-center">
          <p className="text-sm text-muted-foreground">The canvas failed to start.</p>
          {/* The canvas's own words, labelled as such: it chose them. */}
          <p className="max-w-prose text-xs text-muted-foreground">
            Reported by the canvas: {failure.slice(0, 200)}
          </p>
        </div>
      ) : status === 'loading' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-background">
          {loader ?? <p className="text-sm text-muted-foreground">Loading…</p>}
        </div>
      ) : status === 'missing' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-background">
          <p className="text-sm text-muted-foreground">This canvas is not available.</p>
        </div>
      ) : status === 'left' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-background px-6 text-center">
          <p className="text-sm text-muted-foreground">
            The canvas tried to open another page, so it was stopped. Replay to run it again.
          </p>
        </div>
      ) : status === 'error' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-background">
          <p className="text-sm text-muted-foreground">The canvas could not be loaded.</p>
        </div>
      ) : null}
    </div>
  );
}
