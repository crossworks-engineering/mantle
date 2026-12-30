/**
 * The Present canvas FRAME document: what a sandboxed iframe navigates to
 * (GET /api/presents/[id]/frame, docs/proposals/canvas-files.md section 5.2).
 * Pure string building, served by the brain, as the mini-app frame
 * (./app-frame-html.ts) is, minus the bridge: a canvas gets no database, no
 * tools and no network. It is presentation only.
 *
 * The canvas is the agent's own whole HTML document. The frame puts a short
 * PRELUDE before it (after the doctype): the import map, the theme, fonts and
 * kit stylesheets, the compiled Tailwind utilities, the fit, and the error
 * and ready reporters. Everything in the prelude is head content, so the
 * parser stays in the head and the canvas's own `<html>` and `<head>` tags
 * merge into the same document. Being first is what makes the import map
 * apply to every module script the canvas writes.
 *
 * Nothing here is a security boundary on its own. The boundary is the
 * response's CSP header (buildCanvasFrameCsp) and the iframe's
 * `sandbox="allow-scripts"`: an opaque origin, no cookies or storage, no
 * fetch, no form posts, no popups, no top navigation.
 */
import type { CanvasSize } from '@mantle/content-core/canvas';
import { CANVAS_DATA_CALL_TIMEOUT_MS } from '@mantle/content-core/canvas-data';
import { CANVAS_MEDIA_CALL_TIMEOUT_MS } from '@mantle/content-core/canvas-media';

/**
 * The canvas frame CSP, sent as a HEADER (section 5.2). Every source names
 * the brain origin explicitly: the document's origin is opaque, so `'self'`
 * would not mean the brain.
 *
 *  - `sandbox allow-scripts`: the document is sandboxed however it is
 *    reached, even opened directly in a tab.
 *  - Scripts: inline (the canvas IS inline script) and `'unsafe-eval'` for
 *    Alpine.js's attribute expressions (section 6.1), plus the vendored
 *    runtime only. No other host.
 *  - `img-src` and `media-src` are inline only: unlike an app frame, the brain
 *    origin is NOT listed, so a canvas cannot even fire a GET at our own API.
 *  - `connect-src 'none'`, `frame-src 'none'`, `form-action 'none'`,
 *    `base-uri 'none'`: no fetch, XHR, WebSocket, beacon, nested frame or
 *    post.
 *  - `frame-ancestors`: only the brain and the owner UI origins may frame it.
 *  - Workers: blob workers in a live frame; none in a render (`workers:
 *    false`), where a worker's console would reach the renderer past the
 *    page's caps. No library of the runtime needs one (Plotly only for its
 *    map tiles, which need the network).
 */
export function buildCanvasFrameCsp(
  origin: string,
  frameAncestors: readonly string[],
  opts: { workers?: boolean } = {},
): string {
  const ancestors = [...new Set([origin, ...frameAncestors])].join(' ');
  return (
    'sandbox allow-scripts; ' +
    "default-src 'none'; " +
    `script-src 'unsafe-inline' 'unsafe-eval' ${origin}/canvas-runtime/; ` +
    `style-src 'unsafe-inline' ${origin}/canvas-runtime/ ${origin}/share-runtime/; ` +
    'img-src data: blob:; ' +
    `font-src data: ${origin}/canvas-runtime/ ${origin}/share-runtime/ ${origin}/fonts/ ${origin}/Inter/; ` +
    'media-src data: blob:; ' +
    "connect-src 'none'; " +
    "frame-src 'none'; " +
    (opts.workers === false ? "worker-src 'none'; " : 'worker-src blob:; ') +
    "base-uri 'none'; " +
    "form-action 'none'; " +
    `frame-ancestors ${ancestors}`
  );
}

/**
 * The CSP the PARENT requires of whatever loads in a canvas iframe (CSP
 * embedded enforcement: the iframe's `csp` attribute, canvas-sandbox.tsx).
 * The frame document's own header already says all of this and more; what
 * this adds is for a page the canvas navigated its frame to: unless that
 * page answers `Allow-CSP-From`, the browser does not load it, and if it
 * does, it runs under these rules (no network, no forms). The directives an
 * embedder may not require (sandbox, frame-ancestors) are left out.
 * Chromium enforces it (the desktop app is Chromium); elsewhere the other
 * layers stand (the ready proof, the navigation guard).
 */
export function buildCanvasEmbedCsp(origin: string): string {
  return (
    "default-src 'none'; " +
    `script-src 'unsafe-inline' 'unsafe-eval' ${origin}/canvas-runtime/; ` +
    `style-src 'unsafe-inline' ${origin}/canvas-runtime/ ${origin}/share-runtime/; ` +
    'img-src data: blob:; ' +
    `font-src data: ${origin}/canvas-runtime/ ${origin}/share-runtime/ ${origin}/fonts/ ${origin}/Inter/; ` +
    'media-src data: blob:; ' +
    "connect-src 'none'; " +
    "frame-src 'none'; " +
    'worker-src blob:; ' +
    "base-uri 'none'; " +
    "form-action 'none'"
  );
}

/** The present frame's drawer for `look` (a copy of the mini app frame's
 *  /share-runtime/frame-look.js, build-share-runtime.ts). Under
 *  /canvas-runtime/, which `script-src` already allows, so the frame policy
 *  and the parent's embed policy stay as they were. */
export const CANVAS_LOOK_DRAWER = '/canvas-runtime/frame-look.js';

/** JSON for an inline script: `<` and the two JS line separators escaped, so
 *  no value can close the tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Keep CSS text from closing its `<style>` tag (markup hygiene; the canvas
 *  runs its own script in this frame anyway). */
function styleText(css: string): string {
  return css.replace(/<\//g, '<\\/');
}

/**
 * Theme, fit, ready and error, in one classic inline script that runs while
 * the head parses, before the canvas's own scripts.
 *
 *  - WebRTC: removed before any canvas script runs. Its ICE traffic (a STUN
 *    host of the canvas's choice) is not under `connect-src` in Chromium, so
 *    it would be a way out; a canvas has no use for it, and the frame has no
 *    nested frame or other realm to take it back from.
 *  - Theme: the `<html>` class and data-color-theme are set at once (no flash),
 *    then follow the parent's `{v:1, kind:'theme'}` messages. A fixed-theme
 *    canvas ignores them.
 *  - Fit: a fixed design size scales to the frame with letterboxing (body
 *    transformed from its top left corner, recomputed on resize). `fill`
 *    leaves the layout to the canvas.
 *  - Ready and error: `{v:1, kind:'ready'}` on load, and every uncaught error
 *    or rejection as `{v:1, kind:'error', message}` (deduplicated), so the
 *    host can tell a broken canvas from a slow one. The parent checks
 *    `e.source` and accepts nothing else.
 *  - Data (DWG phase 7a): `window.mantle.data` (get, set, delete, list,
 *    info, clear), each a promise; not on a canvas that names an element
 *    mantle (namesMantle), whose window.mantle stays that element. A call is `{v:1, kind:'data', n, id, op,
 *    bucket, key, json, everyone, by}` to the parent, held until `ready` has
 *    gone (the parent takes none before the proof), and answered by
 *    `{v:1, kind:'data-reply', id, ok, result | error}` from the parent only.
 *    `n` is the nonce again, from this closure: the parent drops a data
 *    message without it, so a page the frame navigated to (the same window)
 *    sends nothing it takes. A call waiting for `ready` is held without it;
 *    `n` goes on only in the object handed straight to the parent's
 *    postMessage (captured first), so a canvas that patched a built-in
 *    (Array.prototype.push, a setter on a prototype) never sees it. The
 *    message names no canvas and no login: the
 *    parent binds both, and checks every field (canvas-sandbox.tsx). A
 *    canvas that never calls it sends nothing. With no parent (a render: no
 *    nonce) reads answer empty and writes refuse, at once.
 *  - Media (task a265178d): `window.mantle.media` (url, image, release),
 *    beside data and on the same terms (not on a canvas that names an
 *    element mantle). `url(fileId)` asks the parent for a file's bytes,
 *    `{v:1, kind:'media', n, id, file}`, held until `ready` like a data
 *    call, and resolves to a blob: URL made here from the parent's
 *    `{v:1, kind:'media-reply', id, ok, mime, bytes}` (bytes an
 *    ArrayBuffer, transferred). One URL per file, cached until `release`
 *    or the page goes; a refusal is not cached. `image` is the same call
 *    (the DWG pictures' name). Only when the host asked for media (`m=1`
 *    on the frame URL, so `media: true` here): an older host never answers
 *    a media message, so the call refuses at once instead of waiting, and
 *    a render (no nonce) refuses at once too. The parent decides which
 *    files: those the canvas declared, that the viewer may read.
 *  - Look (docs/agent-ui.md, "Look"; the area capture too): on
 *    `{v:1, kind:'look', id, scale}` from the parent only, the frame
 *    imports its drawer, `/canvas-runtime/frame-look.js` (the mini app
 *    frame's drawer, server/web/server/share-page/frame-look.ts, copied
 *    there by build-share-runtime.ts), and posts one
 *    `{v:1, kind:'look.res', id, ok, dataUrl | error}` back: its own
 *    viewport as a PNG. No policy line moved: `script-src` already allows
 *    `${origin}/canvas-runtime/`, in the header and in the parent's embed
 *    policy. The reply carries no nonce. A canvas could draw itself or
 *    answer for itself anyway; the picture shows only its own frame.
 *  - Height: on `{v:1, kind:'height'}` from the parent only, one
 *    `{v:1, kind:'height.res', height}` back: how tall the canvas is with
 *    nothing left to scroll, in CSS pixels, at the frame's width now. A host
 *    that reads as a page (the knowledge base, an app's guide) makes its box
 *    that tall. 0: the canvas has no height of its own (a deck, a landscape
 *    size, a page that hides its overflow). What scrolls is the page, or an
 *    element that covers the frame; a smaller scroll area stays one. No
 *    nonce, as the look: the canvas may say any number, and the host caps it.
 *  - Leaving: `{v:1, kind:'leaving', n}` as the document unloads (pagehide,
 *    taken in the capture phase, registered before any canvas code runs),
 *    so the parent takes the frame down before a navigated-to page runs.
 *    Not when the page goes into the back-forward cache (`persisted`): it
 *    is kept, not left, and a canvas that never used the store keeps its
 *    frame when the viewer goes Back.
 */
function preludeScript(opts: {
  cls: string;
  colorTheme: string | null;
  followTheme: boolean;
  size: CanvasSize;
  nonce: string;
  /** The canvas names an element mantle (namesMantle): window.mantle stays its. */
  named: boolean;
  /** The host answers `mantle.media` calls (it asked with `m=1`). */
  media: boolean;
}): string {
  const cfg = scriptJson({
    cls: opts.cls,
    ct: opts.colorTheme,
    follow: opts.followTheme,
    size: opts.size === 'fill' ? null : opts.size,
    n: opts.nonce,
    named: opts.named,
    m: opts.media,
  });
  // The script takes itself out of the document as it runs: the nonce lives
  // on only in this closure, out of the canvas's reach (it runs later, in the
  // same document, and could otherwise read the script's text). The parent
  // is read once, first: `window.parent` is replaceable, and a canvas that
  // set it to an object of its own would be handed the nonce at load. The
  // real parent is another origin's window, whose postMessage a canvas
  // cannot change. The bfcache test reads `persisted` through the getter
  // taken here, not off the event: a canvas could redefine it later.
  return `(function(){'use strict';
  var P=window.parent;
  var persisted=(function(){try{var d=Object.getOwnPropertyDescriptor(PageTransitionEvent.prototype,'persisted');
    return d&&typeof d.get==='function'?Function.prototype.call.bind(d.get):null;}catch(_){return null;}})();
  function kept(e){if(!e)return false;if(!persisted)return !!e.persisted;try{return !!persisted(e);}catch(_){return false;}}
  var me=document.currentScript;if(me&&me.parentNode){me.parentNode.removeChild(me);}
  var cfg=${cfg};var h=document.documentElement;var nonce=cfg.n;cfg.n='';
  ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate','RTCSessionDescription'].forEach(function(n){
    try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false});}catch(_){}});
  function theme(cls,ct){h.className=cls||'';if(ct){h.setAttribute('data-color-theme',ct);}else{h.removeAttribute('data-color-theme');}}
  theme(cfg.cls,cfg.ct);
  var waits=Object.create(null),seq=0,up=false,queue=[],qn=0,noHost=!nonce;
  var toStr=Object.prototype.toString,BlobC=typeof Blob==='function'?Blob:null,
    mkUrl=typeof URL==='function'&&URL.createObjectURL?URL.createObjectURL.bind(URL):null,
    rmUrl=typeof URL==='function'&&URL.revokeObjectURL?URL.revokeObjectURL.bind(URL):null;
  var mcache=Object.create(null),murls=Object.create(null),stray=[];
  function revokeAll(){var all=stray;stray=[];for(var f in murls){all.push(murls[f]);}
    murls=Object.create(null);mcache=Object.create(null);
    for(var i=0;i<all.length;i++){try{if(rmUrl)rmUrl(all[i]);}catch(_){}}}
  window.addEventListener('pagehide',function(e){
    if(kept(e))return;revokeAll();
    if(nonce){try{P.postMessage({v:1,kind:'leaving',n:nonce},'*');}catch(_){}}},{capture:true});
  window.addEventListener('message',function(e){
    if(e.source!==P)return;var m=e.data;if(!m||m.v!==1)return;
    if(m.kind==='theme'&&cfg.follow){theme(m.cls,m.colorTheme);}
    else if(m.kind==='data-reply'){var w=waits[m.id];if(!w||w.k!=='d')return;delete waits[m.id];clearTimeout(w.t);
      if(m.ok===true){w.ok(m.result);}else{w.no(new Error(typeof m.error==='string'?m.error.slice(0,300):'the canvas data store refused'));}}
    else if(m.kind==='media-reply'){var x=waits[m.id];if(!x||x.k!=='m')return;delete waits[m.id];clearTimeout(x.t);
      if(m.ok===true&&toStr.call(m.bytes)==='[object ArrayBuffer]'&&typeof m.mime==='string'){x.ok(m);}
      else{x.no(new Error(typeof m.error==='string'?m.error.slice(0,300):'the file could not be loaded'));}}
    else if(m.kind==='height'){var t=0;try{t=tall();}catch(_){}try{P.postMessage({v:1,kind:'height.res',height:t},'*');}catch(_){}}
    else if(m.kind==='look'&&typeof m.id==='string'){look(m.id,typeof m.scale==='number'?m.scale:1);}
  });
  function tall(){
    var z=cfg.size,W=window.innerWidth,H=window.innerHeight,b=document.body;
    if(z)return z.h>z.w?Math.ceil(W*z.h/z.w):0;
    if(!b)return 0;
    function flow(el){return window.getComputedStyle(el).overflowY;}
    // Read with other styles on, put back before anything paints: with no
    // transition of the canvas's own, and where the reader had scrolled to.
    function as(els,css,scroller,read){
      var y=scroller.scrollTop,old=els.map(function(el){return el.getAttribute('style');});
      function back(){els.forEach(function(el,i){if(old[i]===null){el.removeAttribute('style');}else{el.setAttribute('style',old[i]);}});}
      function on(p){els.forEach(function(el){el.style.setProperty(p[0],p[1],'important');});}
      on(['transition','none']);css.forEach(on);
      try{return read();}finally{
        back();on(['transition','none']);void h.offsetHeight;back();
        if(scroller.scrollTop!==y)scroller.scrollTo({top:y,behavior:'instant'});}}
    var all=b.getElementsByTagName('*');
    for(var i=0;i<all.length&&i<5000;i++){var c=all[i];
      if(c.clientHeight<H*0.9||c.clientWidth<W*0.9||!/^(auto|scroll)$/.test(flow(c)))continue;
      var rest=Math.max(0,H-c.clientHeight);
      return Math.ceil(rest+as([c],[['min-height','0'],['max-height','0']],c,function(){return c.scrollHeight;}));}
    if(/^(hidden|clip)$/.test(flow(h))||/^(hidden|clip)$/.test(flow(b)))return 0;
    return Math.ceil(as([h,b],[['min-height','0'],['height','auto']],document.scrollingElement||h,function(){
      return Math.max(h.getBoundingClientRect().height,b.offsetTop+b.scrollHeight);}));
  }
  function look(id,scale){
    function reply(r){r.v=1;r.kind='look.res';r.id=id;try{P.postMessage(r,'*');}catch(_){}}
    import('${CANVAS_LOOK_DRAWER}')
      .then(function(x){return x.drawFrame(scale);})
      .then(function(u){reply({ok:true,dataUrl:u});},
        function(err){reply({ok:false,error:String((err&&err.message)||err).slice(0,300)});});}
  function send(r){try{if(r.f){P.postMessage({v:1,kind:'media',n:nonce,id:r.id,file:r.f},'*');}
      else{P.postMessage({v:1,kind:'data',n:nonce,id:r.id,op:r.op,bucket:r.bucket,key:r.key,json:r.json,everyone:r.everyone,by:r.by},'*');}}
    catch(_){var w=waits[r.id];if(w){delete waits[r.id];clearTimeout(w.t);w.no(new Error(r.f?'the file could not be asked for':'the canvas data store is not available'));}}}
  function call(op,a){return new Promise(function(ok,no){
    if(noHost){
      if(op==='get'){ok(null);}else if(op==='list'){ok([]);}
      else if(op==='info'){ok({canWriteShared:false,readsEveryone:false,me:null,readOnly:true});}
      else{no(new Error('nothing is saved here: this is a picture of the canvas'));}
      return;}
    var id=++seq;var t=setTimeout(function(){if(waits[id]){delete waits[id];no(new Error('the canvas data store did not answer'));}},${CANVAS_DATA_CALL_TIMEOUT_MS + 5_000});
    waits[id]={k:'d',ok:ok,no:no,t:t};
    var r={id:id,op:op,bucket:a.bucket,key:a.key,json:a.json,everyone:a.everyone,by:a.by};
    if(up){send(r);}else{queue[qn++]=r;}
  });}
  function bk(o){return o&&typeof o==='object'&&o.bucket!==undefined?o.bucket:'shared';}
  var data={
    get:function(k,o){return call('get',{bucket:bk(o),key:k}).then(function(r){return r&&typeof r==='object'?r.value:undefined;});},
    set:function(k,v,o){var j;try{j=JSON.stringify(v);}catch(err){return Promise.reject(err);}
      if(j===undefined){return Promise.reject(new TypeError('the value must be JSON'));}
      return call('set',{bucket:bk(o),key:k,json:j}).then(function(){return undefined;});},
    delete:function(k,o){return call('delete',{bucket:bk(o),key:k,by:o&&typeof o==='object'?o.by:undefined}).then(function(r){return !!(r&&r.deleted);});},
    list:function(o){return call('list',{bucket:bk(o),everyone:!!(o&&typeof o==='object'&&o.everyone)});},
    info:function(){return call('info',{});},
    clear:function(){return call('clear',{}).then(function(r){return r&&typeof r.removed==='number'?r.removed:0;});}
  };
  function murl(f){
    if(typeof f!=='string'||!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(f)){
      return Promise.reject(new TypeError('mantle.media takes a file id (a uuid) listed in canvas:assets'));}
    f=f.toLowerCase();
    if(noHost||!cfg.m||!BlobC||!mkUrl){return Promise.reject(new Error('media is not available here'));}
    if(mcache[f])return mcache[f];
    var p=new Promise(function(ok,no){
      var id=++seq;var t=setTimeout(function(){if(waits[id]){delete waits[id];no(new Error('the file did not arrive'));}},${CANVAS_MEDIA_CALL_TIMEOUT_MS + 5_000});
      waits[id]={k:'m',t:t,no:no,ok:function(m){
        try{var u=mkUrl(new BlobC([m.bytes],{type:m.mime}));if(mcache[f]===p){murls[f]=u;}else{stray.push(u);}ok(u);}catch(err){no(err);}}};
      var r={id:id,f:f};if(up){send(r);}else{queue[qn++]=r;}
    });
    mcache[f]=p;
    p.then(null,function(){if(mcache[f]===p){delete mcache[f];}});
    return p;
  }
  function mrel(f){if(typeof f!=='string')return;f=f.toLowerCase();var u=murls[f];
    delete murls[f];delete mcache[f];if(u){try{if(rmUrl)rmUrl(u);}catch(_){}}}
  var media={url:murl,image:murl,release:mrel};
  if(!cfg.named&&!('mantle' in window)){try{window.mantle=Object.freeze({data:Object.freeze(data),media:Object.freeze(media)});}catch(_){}}
  if(cfg.size){
    var fit=function(){var W=cfg.size.w,H=cfg.size.h,iw=window.innerWidth||W,ih=window.innerHeight||H;
      var s=Math.min(iw/W,ih/H);if(!(s>0))s=1;
      h.style.setProperty('--canvas-scale',String(s));
      h.style.setProperty('--canvas-x',((iw-W*s)/2)+'px');
      h.style.setProperty('--canvas-y',((ih-H*s)/2)+'px');};
    fit();window.addEventListener('resize',fit);
  }
  var last='';
  function report(msg){var t=String(msg||'the canvas failed');if(t===last)return;last=t;
    try{P.postMessage({v:1,kind:'error',message:t.slice(0,500)},'*');}catch(_){}}
  window.addEventListener('error',function(e){
    if(e&&e.target&&e.target!==window&&e.target.tagName)return;
    report((e&&(e.message||(e.error&&e.error.message)))||'the canvas failed');},true);
  window.addEventListener('unhandledrejection',function(e){
    report((e&&e.reason&&(e.reason.message||e.reason))||'the canvas failed');});
  window.addEventListener('load',function(){
    try{P.postMessage({v:1,kind:'ready',n:nonce},'*');}catch(_){}
    up=true;var q=queue,k=qn;queue=null;qn=0;for(var i=0;i<k;i++){send(q[i]);}});
})();`;
}

/** Whether the canvas names an element mantle (id="mantle", or name="mantle"
 *  on a form, img, embed, object or iframe): the browser hands that element
 *  out as window.mantle, and the prelude's own window.mantle would hide it.
 *  The prelude runs before the canvas body is parsed, so it reads this from
 *  the source; a false match only costs that canvas mantle.data. Linear: no
 *  nested repeat. */
export function namesMantle(source: string): boolean {
  return /(?:^|[\s"'/])(?:[iI][dD]|[nN][aA][mM][eE])\s*=\s*(?:"mantle"|'mantle'|mantle(?=[\s/>]|$))/.test(
    source,
  );
}

/** The ground and fit rules. A fixed canvas draws its body at the design
 *  size, scaled and centred; the html ground around it is the letterbox. */
function layoutCss(size: CanvasSize): string {
  if (size === 'fill') {
    return 'html,body{margin:0;height:100%}body{background:var(--background);color:var(--foreground)}';
  }
  return (
    'html{margin:0;height:100%;overflow:hidden;' +
    'background:color-mix(in oklab,var(--foreground) 8%,var(--background))}' +
    `body{position:absolute!important;left:0!important;top:0!important;margin:0!important;` +
    `width:${size.w}px!important;height:${size.h}px!important;overflow:hidden;` +
    'transform-origin:0 0!important;' +
    'transform:translate(var(--canvas-x,0px),var(--canvas-y,0px)) scale(var(--canvas-scale,1))!important;' +
    'background:var(--background);color:var(--foreground)}'
  );
}

/** The canvas source without a leading BOM or doctype (comments before it
 *  kept): the frame writes its own doctype first, so the document never
 *  parses in quirks mode. A linear scan, not a regex: a nested repeat over
 *  comments backtracks exponentially when no doctype follows, and this runs
 *  on every frame load (the canvas audit, 2026-10-24). */
export function stripLeadingDoctype(source: string): string {
  const start = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  let i = start;
  for (;;) {
    while (i < source.length && /\s/.test(source[i]!)) i++;
    if (!source.startsWith('<!--', i)) break;
    const end = source.indexOf('-->', i + 4);
    if (end < 0) return source.slice(start);
    i = end + 3;
  }
  const doctype = /^<!doctype[^>]*>/i.exec(source.slice(i, i + 1024));
  return doctype
    ? source.slice(start, i) + source.slice(i + doctype[0].length)
    : source.slice(start);
}

export function buildCanvasFrameHtml(opts: {
  /** The canvas: the agent's whole HTML document (the stored source). */
  source: string;
  /** Tailwind utilities compiled from the source on save ('' for none). */
  css: string;
  /** The canvas runtime import map JSON ({ imports }). */
  importMapJson: string;
  /** The host page's `<html>` class and data-color-theme at mint time; live
   *  changes arrive as theme messages. */
  cls: string;
  colorTheme: string | null;
  /** From the canvas head (parseCanvasHead). */
  size: CanvasSize;
  theme: 'follow' | 'fixed';
  /** `@font-face` rules for Inter and the Appearance library, plus the
   *  owner's font vars (`:root{--font-sans:...}`). */
  fontCss: string;
  /** The frame's proof for its parent (canvasFrameNonce); '' for a render
   *  with no parent. */
  nonce?: string;
  /** The host answers `mantle.media` (its frame URL said `m=1`). Never in a
   *  render: with no nonce, media refuses whatever this says. */
  media?: boolean;
}): string {
  const follow = opts.theme !== 'fixed';
  // A fixed canvas wears the light baseline: no dark class, no colour theme.
  const cls = follow ? opts.cls : '';
  const colorTheme = follow ? opts.colorTheme : null;
  const source = stripLeadingDoctype(opts.source);
  const prelude = [
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<script type="importmap">${opts.importMapJson.replace(/<\//g, '<\\/')}</script>`,
    '<link rel="stylesheet" href="/share-runtime/styles.css" />',
    '<link rel="stylesheet" href="/share-runtime/katex/katex.min.css" />',
    `<style>${styleText(opts.fontCss)}</style>`,
    `<style>${styleText(opts.css)}</style>`,
    `<style>${layoutCss(opts.size)}</style>`,
    `<script>${preludeScript({ cls, colorTheme, followTheme: follow, size: opts.size, nonce: opts.nonce ?? '', named: namesMantle(source), media: opts.media === true && !!opts.nonce })}</script>`,
  ].join('\n');
  return `<!doctype html>\n${prelude}\n${source}`;
}
