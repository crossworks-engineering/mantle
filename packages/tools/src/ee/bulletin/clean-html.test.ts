import { describe, expect, it } from 'vitest';

import { cleanPageHtml, decodeEntities } from './clean-html';
import { absoluteUrl, parseShareLink } from './link';

const SRC = 'https://source.example';

describe('share links', () => {
  it('reads a public share link in its one written form', () => {
    expect(parseShareLink('https://source.example/s/Abc_123-xyz/')).toEqual({
      origin: SRC,
      token: 'Abc_123-xyz',
      url: `${SRC}/s/Abc_123-xyz`,
    });
    expect(parseShareLink(' http://10.0.0.5:3000/s/abcdefgh?x=1#y ')?.url).toBe(
      'http://10.0.0.5:3000/s/abcdefgh',
    );
  });

  it('refuses anything that is not one', () => {
    for (const bad of [
      '',
      'not a url',
      'ftp://source.example/s/abcdefgh',
      'javascript:alert(1)//s/abcdefgh',
      'https://user:pw@source.example/s/abcdefgh',
      'https://source.example/s/abcdefgh/view',
      'https://source.example/p/abcdefgh',
      'https://source.example/s/short',
      'https://source.example/s/bad%20token',
      42,
      null,
    ]) {
      expect(parseShareLink(bad)).toBeNull();
    }
  });

  it('makes a link absolute on the source box, http(s) only', () => {
    expect(absoluteUrl('/s/abcdefgh/a/f1', SRC)).toBe(`${SRC}/s/abcdefgh/a/f1`);
    expect(absoluteUrl('https://cdn.example/p.png', SRC)).toBe('https://cdn.example/p.png');
    expect(absoluteUrl('javascript:alert(1)', SRC)).toBeNull();
    expect(absoluteUrl('data:image/png;base64,AAAA', SRC)).toBeNull();
    expect(absoluteUrl('', SRC)).toBeNull();
    expect(absoluteUrl(7, SRC)).toBeNull();
  });
});

describe('cleanPageHtml', () => {
  it('keeps a page, and makes its pictures and links absolute on the source box', async () => {
    const out = await cleanPageHtml(
      '<h2 id="h-1">Safety week</h2><p>Read <a href="/s/abcdefgh">the guide</a> &amp; ask.</p>' +
        '<figure><img src="/s/abcdefgh/a/f1" alt="crew"></figure>' +
        '<div data-callout="info" class="callout"><p>Note</p></div>' +
        '<ul data-type="taskList"><li><input type="checkbox" checked> done</li></ul>',
      SRC,
    );
    expect(out.html).toContain('<h2 id="h-1">Safety week</h2>');
    expect(out.html).toContain(
      `<a href="${SRC}/s/abcdefgh" target="_blank" rel="noopener noreferrer">the guide</a>`,
    );
    expect(out.html).toContain(`src="${SRC}/s/abcdefgh/a/f1"`);
    expect(out.html).toContain('data-callout="info"');
    expect(out.html).toMatch(/<input type="checkbox" checked disabled/);
    expect(out.image).toBe(`${SRC}/s/abcdefgh/a/f1`);
    expect(out.text).toBe('Safety week Read the guide & ask. Note done');
  });

  it('removes what can run, load or ask, with its content', async () => {
    const out = await cleanPageHtml(
      '<p onclick="steal()">hi<script>steal()</script></p>' +
        '<style>body{display:none}</style><iframe src="https://evil.example"></iframe>' +
        '<form action="/x"><input type="text" name="pw"><button>go</button></form>' +
        '<a href="javascript:steal()">x</a><img src="data:image/svg+xml,AAA" onerror="steal()">' +
        '<svg><foreignObject><p>in</p></foreignObject><use href="#a"/></svg>' +
        '<span style="background:url(https://evil.example/t)">s</span>' +
        '<custom-el>kept text</custom-el><!-- a comment -->',
      SRC,
    );
    expect(out.html).not.toMatch(
      /script|onclick|onerror|iframe|<form|<button|<style|javascript|foreignObject|<use|url\(|comment|type="text"/i,
    );
    expect(out.html).toContain('<p>hi</p>');
    expect(out.html).toContain('<a>x</a>');
    expect(out.html).toContain('<img loading="lazy" referrerpolicy="no-referrer">');
    expect(out.html).toContain('<span>s</span>');
    expect(out.html).toContain('kept text');
    expect(out.html).not.toContain('custom-el');
    expect(out.image).toBeNull();
    expect(out.text).not.toContain('steal');
  });

  it('keeps an in-page anchor and a mail link as they are', async () => {
    const out = await cleanPageHtml(
      '<a href="#h-1">up</a> <a href="mailto:a@b.example">mail</a>',
      SRC,
    );
    expect(out.html).toBe(
      '<a href="#h-1">up</a> <a href="mailto:a@b.example" target="_blank" rel="noopener noreferrer">mail</a>',
    );
  });

  it('decodes the entities a renderer writes', () => {
    expect(decodeEntities('a &lt;b&gt; &quot;c&quot; &#39;d&#x27; &nbsp;&amp;amp; &bogus;')).toBe(
      `a <b> "c" 'd'  &amp; &bogus;`,
    );
  });
});
