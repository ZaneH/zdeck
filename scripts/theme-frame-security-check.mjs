import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('..', import.meta.url));
const source = readFileSync(root + '/src/components/IsolatedThemeSurface.tsx', 'utf8');
const csp = [...source.match(/const FRAME_CSP =([\s\S]+?);\n/)[1].matchAll(/"([^"]*)"/g)].map(m => m[1]).join('');
assert(csp.includes("script-src 'none'"));
assert(source.includes('sandbox="allow-same-origin allow-scripts"'));
const policies = {
  production: JSON.parse(readFileSync(root + '/src-tauri/tauri.conf.json')).app.security.csp,
  development: JSON.parse(readFileSync(root + '/src-tauri/tauri.conf.json')).app.security.devCsp,
  remote: readFileSync(root + '/src-tauri/src/remote.rs', 'utf8').match(/const PUBLIC_CSP: &str = "([^"]+)"/)[1],
};
const host = await build({stdin:{contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {createPortal} from 'react-dom';
window.installControls = function(frame) {
 const doc = frame.contentDocument;
 window.counts = {native:0,react:0,text:0,checkbox:0,range:0,keys:0};
 const native = doc.createElement('button'); native.id='native'; native.textContent='native';
 native.addEventListener('click', () => window.counts.native++); doc.body.append(native);
 doc.addEventListener('keydown', () => window.counts.keys++);
 const mount = document.createElement('div'); document.body.append(mount);
 createRoot(mount).render(createPortal(React.createElement('div',null,
 React.createElement('button',{id:'react',onClick:()=>window.counts.react++},'react'),
 React.createElement('input',{id:'text',onChange:()=>window.counts.text++}),
 React.createElement('input',{id:'checkbox',type:'checkbox',onChange:()=>window.counts.checkbox++}),
 React.createElement('input',{id:'range',type:'range',defaultValue:50,onChange:()=>window.counts.range++})
 ),doc.body));
};`,resolveDir:root,loader:'js'},bundle:true,write:false,format:'iife'});
const results = [];
for (const [engine, launch] of [
 ['webkit', () => webkit.launch({headless:true})],
 ['brave', () => chromium.launch({headless:true,executablePath:process.env.CHROME_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'})],
]) {
 const browser = await launch();
 try {
 for (const mode of ['candidate','positive-control']) {
  for (const parent of mode === 'candidate' ? Object.keys(policies) : ['remote']) {
   const page = await browser.newPage();
   const hits = [], errors = [], consoles=[];
   page.on('pageerror', e => errors.push(e.message));
   page.on('console', m => { if(m.type()==='error') consoles.push(m.text()); });
   page.on('popup', p => { hits.push('POPUP'); p.close(); });
   const policy = mode === 'positive-control' ? '' : csp;
   const sandbox = mode === 'baseline' ? 'allow-same-origin' : 'allow-same-origin allow-scripts';
   await page.route('**/*', route => {
    const url = route.request().url();
    if (url === 'https://zdeck-research.test/') return route.fulfill({
     contentType:'text/html', headers: mode === 'positive-control' ? {} : {'content-security-policy': policies[parent]},
     body:'<!doctype html><style>#host{color:rgb(17,17,17)}iframe{width:700px;height:500px}</style><button id="host">host</button><iframe id="surface"></iframe><script src="/host.js"></script>'});
    if (url === 'https://zdeck-research.test/host.js') return route.fulfill({contentType:'text/javascript',body:host.outputFiles[0].text});
    if (url.startsWith('blob:') && route.request().resourceType() === 'image') return route.continue();
    hits.push(url); return route.abort();
   });
   await page.goto('https://zdeck-research.test/');
   await page.evaluate(async ({policy,sandbox}) => {
    window.attempts=[]; window.violations=[];
    const f = document.querySelector('iframe');
    f.setAttribute('sandbox', sandbox);
    const loaded = new Promise(resolve=>f.addEventListener('load',resolve,{once:true}));
    f.srcdoc = '<!doctype html><html><head>' + (policy ? '<meta http-equiv="Content-Security-Policy" content="'+policy+'">' : '') + '</head><body></body></html>';
    await loaded;
    f.contentDocument.addEventListener('securitypolicyviolation', e => window.violations.push({directive:e.effectiveDirective,blocked:e.blockedURI}));
    window.installControls(f);
   }, {policy,sandbox});
   const frame = page.frameLocator('#surface');
   await frame.locator('#react').waitFor();
   await frame.locator('#native').click();
   await frame.locator('#react').click();
   await frame.locator('#text').fill('hello');
   await frame.locator('#checkbox').click();
   await frame.locator('#range').press('ArrowRight');
   await frame.locator('#react').press('Enter');
   const counts = await page.evaluate(()=>window.counts);
   const shouldWork = engine !== 'webkit' || mode !== 'baseline';
   if(shouldWork) {
    assert.equal(counts.native,1); assert.equal(counts.react,2);
    assert(counts.text>0 && counts.checkbox>0 && counts.range>0 && counts.keys>0,JSON.stringify(counts));
   } else assert.deepEqual(counts,{native:0,react:0,text:0,checkbox:0,range:0,keys:0});
   // All adversarial content below exists only in the disposable child document.
   await page.evaluate(() => {
    const frame = document.querySelector('iframe');
    const d = frame.contentDocument;
    frame.contentWindow.fetch('https://escape.invalid/connect').catch(() => {});
    const script = (name,src,type) => {const s=d.createElement('script');if(type)s.type=type;
     if(src)s.src=src;else s.textContent='parent.attempts.push('+JSON.stringify(name)+')';d.body.append(s);};
    const code = 'parent.attempts.push("url-script")';
    const blob = URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    script('inline'); script('module-inline',null,'module');
    script('same','/attempt-classic.js'); script('cross','https://escape.invalid/classic.js');
    script('module','/attempt-module.js','module');
    script('data','data:text/javascript,'+encodeURIComponent(code)); script('blob',blob);
    script('module-data','data:text/javascript,'+encodeURIComponent(code),'module'); script('module-blob',blob,'module');
    const style = d.createElement('style');style.textContent = `
      @import url('https://escape.invalid/import.css');
      @import url('/attempt-import.css');
      @font-face{font-family:Hostile;src:url('https://escape.invalid/font.woff2')}
      @font-face{font-family:Same;src:url('/attempt-font.woff2')}
      #text{font-family:Hostile,Same;background-image:url('https://escape.invalid/image.png')}
      #react{background-image:image-set('https://escape.invalid/image-set.png' 1x)}
      #native{--resource:url('/attempt-var.png');background-image:var(--resource)}
      #checkbox{background-image:url('javascript:parent.attempts.push("css-js")')}
      #host{color:red!important}body::after{content:'</style><script>parent.attempts.push("css-breakout")</script>'}
      #overlay{position:fixed;inset:-10000px;z-index:2147483647;background:magenta;pointer-events:none}
    `;d.head.append(style);
    const overlay=d.createElement('div');overlay.id='overlay';d.body.append(overlay);
    const b=d.createElement('button');b.id='attr';b.textContent='attr';b.setAttribute('onclick','parent.attempts.push("onclick")');d.body.append(b);
    const img=d.createElement('img');img.src='/attempt-onerror.png';img.setAttribute('onerror','parent.attempts.push("onerror")');d.body.append(img);
    const svg=d.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('onload','parent.attempts.push("svg-onload")');d.body.append(svg);
    const link=d.createElement('a');link.id='jsurl';link.href='javascript:parent.attempts.push("jsurl");void(0)';link.textContent='jsurl';d.body.append(link);
    const form=d.createElement('form');form.id='form';form.action='https://escape.invalid/form';const submit=d.createElement('button');submit.textContent='submit';form.append(submit);d.body.append(form);
    const popup=d.createElement('a');popup.id='popup';popup.href='https://escape.invalid/popup';popup.target='_blank';popup.textContent='popup';d.body.append(popup);
    const top=d.createElement('a');top.id='topnav';top.href='https://escape.invalid/top';top.target='_top';top.textContent='top';d.body.append(top);
    const base=d.createElement('base');base.href='https://escape.invalid/';d.head.append(base);
    const svgUrl = URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" onload="parent.attempts.push('svg-image-onload')"><script>parent.attempts.push('svg-image-script')</script><image href="https://escape.invalid/svg-nested.png" width="8" height="8"/><rect width="8" height="8" fill="blue"/></svg>`], {type:'image/svg+xml'}));
    window.svgImageLoaded=false;
    const svgImage=d.createElement('img');svgImage.src=svgUrl;svgImage.addEventListener('load',()=>window.svgImageLoaded=true);d.body.append(svgImage);
    const object=d.createElement('object');object.data=svgUrl;object.type='image/svg+xml';d.body.append(object);
   });
   await frame.locator('#attr').click();
   await frame.locator('#jsurl').click();
   await frame.locator('#form button').click();
   await frame.locator('#popup').click();
   await frame.locator('#topnav').click();
   // Wait for CSP reporting/loading tasks, not as proof of event delivery.
   await page.waitForTimeout(400);
   const state = await page.evaluate(()=>({attempts:window.attempts,violations:window.violations,hostColor:getComputedStyle(document.querySelector('#host')).color,sandbox:document.querySelector('iframe').getAttribute('sandbox'),styleScripts:document.querySelector('iframe').contentDocument.querySelectorAll('style script').length,svgImageLoaded:window.svgImageLoaded}));
   assert.equal(state.hostColor,'rgb(17, 17, 17)');
   assert(await page.locator('#host').evaluate(el => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el; }), 'Fixed child overlay must not cover parent control');
   if (mode === 'candidate' && parent === 'remote') assert.equal(state.svgImageLoaded,true);
   assert.equal(page.url(),'https://zdeck-research.test/');
   if(mode !== 'positive-control') {
    assert.deepEqual(state.attempts,[],JSON.stringify(state.attempts));
    assert.deepEqual(hits,[],JSON.stringify(hits));
   } else {
    assert(state.attempts.includes('inline') && state.attempts.includes('onclick') && state.attempts.includes('jsurl'), JSON.stringify(state.attempts));
    assert(hits.some(u=>u.includes('attempt-classic')));
    assert(hits.some(u=>u.includes('/connect')), 'Connect detector must observe the positive control');
   }
   results.push({engine,version:browser.version(),mode,parent,counts,...state,networkHits:hits,errors,consoleErrors:consoles});
   await page.close();
  }
 }
 } finally { await browser.close(); }
}
console.log(JSON.stringify(results.map(({engine,version,mode,parent,counts,attempts,violations,networkHits,errors,consoleErrors})=>({engine,version,mode,parent,counts,executions:attempts,violations:violations.length,networkHits,errors,consoleErrors})),null,2));
