#!/usr/bin/env node
// Runs on the built site, after Hugo or Jekyll. On content pages it adds:
//   1. Admiral's tag, which asks visitors who block ads to allow them. The message is set at app.getadmiral.com.
//   2. An ad after every third paragraph of the article, four at most. Each loads just before it comes into view.
// Home, list and legal pages are left alone.
//
//   node scripts/add-ads.mjs public
//
// Each build fetches the current Admiral tag, as Admiral advises. If that fails, it uses the saved copy beside this
// file, so a build never depends on Admiral being up. Docs: https://docs.getadmiral.com/docs/install-api
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const AD_CLIENT = 'ca-pub-7616051391644176';
const EVERY = 3, WORDS = 110, MOST = 4;   // paragraphs and words between ads, ads on a page
const AD = `<aside class="in-ad" aria-label="Advertisement"><ins class="ad-wait" style="display:block;text-align:center" data-ad-layout="in-article" data-ad-format="fluid" data-ad-client="${AD_CLIENT}" data-ad-slot="1116487453"></ins></aside>`;
const STYLE = `<style>.in-ad{margin:24px 0;min-height:280px;text-align:center}.in-ad::before{content:"Advertisement";display:block;margin:0 0 4px;font:400 12px/16px system-ui,sans-serif;color:#62665b}.no-ads .in-ad,.in-ad:has(ins[data-ad-status=unfilled]){display:none}@media print{.in-ad{display:none}}</style>`;
// Until an ad is near the screen its class is "ad-wait", because AdSense fills the first waiting "adsbygoogle" on the page.
const LOADER = `<script>(function(){var d=document,s=d.createElement("script");s.async=true;s.crossOrigin="anonymous";s.src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${AD_CLIENT}";s.onerror=function(){d.documentElement.classList.add("no-ads")};if(d.querySelector('script[src*="adsbygoogle.js"]')){fetch(s.src,{mode:"no-cors"}).catch(s.onerror)}else d.head.appendChild(s);if(!window.IntersectionObserver)return;var o=new IntersectionObserver(function(a){a.forEach(function(e){if(!e.isIntersecting)return;o.unobserve(e.target);var i=e.target.querySelector("ins.ad-wait");if(!i)return;i.className="adsbygoogle";(window.adsbygoogle=window.adsbygoogle||[]).push({})})},{rootMargin:"600px 0px"});d.querySelectorAll(".in-ad").forEach(function(e){o.observe(e)})})()</script>`;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const TAGS = /<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1\s*>|<(\/?)([a-z][a-z0-9-]*)\b(?:"[^"]*"|'[^']*'|[^"'>])*>/gi;
const words = (html) => html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;

/** Where the inside of the first element with this class starts and ends, or undefined. */
export function inside(html, className) {
  const open = new RegExp(`<([a-z]+)\\b[^>]*\\sclass=(?:"[^"]*(?<![\\w-])${className}(?![\\w-])[^"]*"|'[^']*(?<![\\w-])${className}(?![\\w-])[^']*'|${className}(?=[\\s>]))[^>]*>`, 'i').exec(html);
  if (!open) return undefined;
  const start = open.index + open[0].length;
  let depth = 1;
  for (const tag of html.slice(start).matchAll(TAGS)) {
    const name = tag[3]?.toLowerCase();
    if (!name || VOID.has(name)) continue;
    depth += tag[2] ? -1 : 1;
    if (depth === 0) return [start, start + tag.index];
  }
  return undefined;
}

/** Never splits a paragraph from the list or table it introduces, sits under a heading, or comes last. */
export function withParagraphAds(html) {
  const spots = [];
  let depth = 0, start = 0, paragraphs = 0, read = 0;
  for (const tag of html.matchAll(TAGS)) {
    const name = tag[3]?.toLowerCase();
    if (!name || VOID.has(name)) continue;
    if (!tag[2]) {
      if (depth === 0) start = tag.index;
      depth += 1;
      continue;
    }
    depth -= 1;
    if (depth < 0) return html;   // Broken markup: leave the page as it is.
    if (depth !== 0) continue;
    const end = tag.index + tag[0].length, block = html.slice(start, end), count = words(block);
    read += count;
    if (name !== 'p' || !count) continue;
    paragraphs += 1;
    const next = /^\s*<([a-z][a-z0-9]*)/i.exec(html.slice(end))?.[1].toLowerCase();
    if (paragraphs < EVERY || read < WORDS || block.replace(/<[^>]*>/g, '').trim().endsWith(':') || !/^(?:p|h[2-6])$/.test(next ?? '')) continue;
    if (words(html.slice(end)) < 60) break;
    spots.push(end);
    paragraphs = read = 0;
    if (spots.length === MOST) break;
  }
  return spots.reduceRight((out, at) => out.slice(0, at) + AD + out.slice(at), html);
}

async function admiralTag(property) {
  let body;
  try {
    const res = await fetch(`https://delivery.api.getadmiral.com/script/${property}/bootstrap?cacheable=true`, { signal: AbortSignal.timeout(10_000) });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    body = await res.text();
    if (body.length < 1000 || /<\/script|<!--/i.test(body)) throw new Error('unexpected answer');
  } catch (e) {
    console.warn(`Admiral tag: using the saved copy (${e.message})`);
    body = await fs.readFile(new URL('./admiral-tag.txt', import.meta.url), 'utf8');
  }
  return body.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => `<script>${line}</script>`).join('');
}

async function main(site) {
  const config = JSON.parse(await fs.readFile(new URL('./add-ads.json', import.meta.url), 'utf8'));
  const tag = await admiralTag(config.admiral);
  const isContent = new RegExp(config.pages, 'i'), skip = new RegExp(config.skip, 'i');
  const markup = new RegExp(config.markup ?? '', 'i');
  let pages = 0, ads = 0, left = 0;
  const work = async (file) => {
    const url = `/${path.relative(site, file).split(path.sep).join('/').replace(/index\.html$/, '')}`;
    if (!isContent.test(url) || skip.test(url)) { left++; return; }
    let html = await fs.readFile(file, 'utf8');
    if (!markup.test(html) || html.includes('class="in-ad"') || /http-equiv=["']?refresh/i.test(html.slice(0, 2000))) { left++; return; }
    let at;
    for (const name of config.article) if ((at = inside(html, name))) break;
    let added = 0;
    if (at) {
      const article = withParagraphAds(html.slice(...at));
      added = article.split(AD).length - 1;
      html = html.slice(0, at[0]) + article + html.slice(at[1]);
    }
    if (!/<\/head>/i.test(html)) { left++; return; }
    html = html.replace(/<\/head>/i, (end) => tag + (added ? STYLE : '') + end);
    if (added) html = html.replace(/<\/body>(?![\s\S]*<\/body>)/i, (end) => LOADER + end);
    await fs.writeFile(file, html);
    pages++; ads += added;
  };
  const batch = [];
  for await (const entry of await fs.opendir(site, { recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
    batch.push(path.join(entry.parentPath, entry.name));
    if (batch.length === 64) await Promise.all(batch.splice(0).map(work));
  }
  await Promise.all(batch.map(work));
  console.log(`Ads: ${pages} content pages with Admiral, ${ads} ads between paragraphs, ${left} other pages left alone`);
  if (!pages) throw new Error('no content page found: check "pages" and "markup" in add-ads.json');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (!process.argv[2]) { console.error('usage: add-ads.mjs <site output dir>'); process.exit(1); }
  await main(process.argv[2]);
}
