/** Two real browsers on one board. Usage: node e2e/run.mjs [address]   (defaults to wrangler dev on 8788) */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://127.0.0.1:8788';
mkdirSync('e2e/out', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
const open = async (path, options = {}, ready = '.tools') => {
  const context = await browser.newContext({ viewport: { width: 1360, height: 820 }, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|WebSocket/.test(m.text()) && errors.push(m.text()));
  const failed = [];
  page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400 || (r.url().endsWith('.js') && !/javascript/.test(r.headers()['content-type'] ?? ''))) failed.push(`${r.url()} ${r.status()} ${r.headers()['content-type']}`); });
  await page.goto(base + path);
  await page.waitForSelector(ready).catch(async (e) => { console.log(`${path} did not open.`, errors, failed, (await page.content()).slice(0, 1500)); throw e; });
  return { page, context };
};
const step = async (name, run) => {
  const started = Date.now();
  await run();
  console.log(`ok  ${name} (${Date.now() - started} ms)`);
};
const until = async (what, check, ms = 6000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
};
const shapes = (page) => page.evaluate(() => window.plumb?.drawing.all().map(({ points, ...s }) => ({ ...s, pen: !!points })));
/** Draws through real mouse events, with a shaky hand. */
const sketch = async (page, corners) => {
  await page.mouse.move(...corners[0]);
  await page.mouse.down();
  let n = 0;
  for (let i = 0; i + 1 < corners.length; i++)
    for (let t = 0.05; t <= 1.001; t += 0.05, n++)
      await page.mouse.move(corners[i][0] + (corners[i + 1][0] - corners[i][0]) * t + Math.sin(n / 2) * 2.5, corners[i][1] + (corners[i + 1][1] - corners[i][1]) * t + Math.cos(n / 2.6) * 2.5);
  await page.mouse.up();
};

const test = !base.includes('127.0.0.1') ? 'live site' : 'local';
console.log(`Testing ${base} (${test})`);
const a = await open('/');
await step('the opening draws its plan by itself, and a key finishes it', async () => {
  await until('first shape', async () => (await shapes(a.page)).length > 0);
  await a.page.keyboard.press('Shift');
  await until('whole plan', async () => (await shapes(a.page)).length === 12 && !(await a.page.evaluate(() => window.plumb.editor.pencil)));
});
await step('front page: sketch a box and it becomes a box', async () => {
  const before = (await shapes(a.page)).length;
  await sketch(a.page, [[150, 500], [330, 506], [325, 620], [146, 616], [152, 502]]);
  const all = await shapes(a.page);
  assert.equal(all.length, before + 1);
  assert.equal(all.at(-1).kind, 'rect');
  await a.page.waitForTimeout(350);
  await a.page.screenshot({ path: 'e2e/out/front.png' });
});
await step('one undo gives the sketch back', async () => {
  await a.page.click('text=Keep my sketch instead');
  assert.equal((await shapes(a.page)).at(-1).pen, true);
  await a.page.keyboard.press('Control+Shift+z');
  assert.equal((await shapes(a.page)).at(-1).kind, 'rect');
});
await step('starting a shared board keeps the drawing', async () => {
  const before = (await shapes(a.page)).length;
  await a.page.click('text=Start a shared board');
  await a.page.waitForURL(/\/b\/[a-z0-9]{12}$/);
  await until('drawing carried over', async () => (await shapes(a.page))?.length === before);
});
const path = new URL(a.page.url()).pathname;
const b = await open(path);
await step('a second person sees everything', async () => {
  const n = (await shapes(a.page)).length;
  await until('same shapes', async () => (await shapes(b.page)).length === n);
});
await step('and sees new work and the pointer live', async () => {
  await a.page.keyboard.press('r');
  await a.page.mouse.move(500, 560);
  await a.page.mouse.down();
  await a.page.mouse.move(640, 640, { steps: 6 });
  await a.page.mouse.up();
  const mine = (await shapes(a.page)).at(-1).id;
  const t = Date.now();
  await until('shape arrives', async () => (await shapes(b.page)).some((s) => s.id === mine));
  console.log(`    new shape reached the other browser within ${Date.now() - t} ms`);
  await until('pointer arrives', () => b.page.evaluate(() => [...window.plumb.editor.connection().others.values()].some((o) => o.cursor)));
  await b.page.screenshot({ path: 'e2e/out/second-person.png' });
});
await step('a line between two shapes becomes an arrow holding both', async () => {
  const ids = (await shapes(a.page)).filter((s) => s.kind === 'rect').slice(-2);
  const at = await a.page.evaluate((list) => list.map((s) => window.plumb.editor.toScreen({ x: s.x + s.w / 2, y: s.y + s.h / 2 })), ids);
  await a.page.keyboard.press('p');
  await sketch(a.page, at.map((p) => [p.x, p.y]));
  const last = (await shapes(a.page)).find((s) => s.kind === 'arrow' && s.from === ids[0].id && s.to === ids[1].id);
  assert.ok(last, 'expected an arrow holding both shapes');
});
await step('both people work offline, reconnect, and nothing is lost', async () => {
  await b.context.setOffline(true);
  await b.page.evaluate(() => dispatchEvent(new Event('offline')));
  await until('b is offline', () => b.page.locator('.status').isVisible());
  const target = (await shapes(a.page)).find((s) => s.kind === 'ellipse').id;
  await b.page.evaluate((id) => window.plumb.drawing.change(id, { color: 'coral' }), target);
  await a.page.evaluate((id) => window.plumb.drawing.change(id, { text: 'Ship by noon' }), target);
  await b.context.setOffline(false);
  await b.page.evaluate(() => dispatchEvent(new Event('online')));
  for (const { page } of [a, b]) await until('merged', async () => {
    const s = (await shapes(page)).find((x) => x.id === target);
    return s.color === 'coral' && s.text === 'Ship by noon';
  }, 15000);
  assert.deepEqual(await shapes(a.page), await shapes(b.page));
});
await step('typing in a shape', async () => {
  await a.page.keyboard.press('Escape');
  const s = (await shapes(a.page)).find((x) => x.text === 'Pack it');
  const p = await a.page.evaluate((q) => window.plumb.editor.toScreen({ x: q.x + q.w / 2, y: q.y + q.h / 2 }), s);
  await a.page.keyboard.press('v');
  await a.page.mouse.dblclick(p.x, p.y);
  await a.page.waitForSelector('textarea');
  await a.page.waitForTimeout(60);
  await a.page.keyboard.type('Wrap it well');
  await a.page.screenshot({ path: 'e2e/out/typing.png' });
  await a.page.keyboard.press('Escape');
  await until('text arrives', async () => (await shapes(b.page)).find((x) => x.id === s.id).text === 'Wrap it well');
});
await step('everything is still there after both leave and come back', async () => {
  await a.page.waitForTimeout(1500);
  const n = (await shapes(a.page)).length;
  await a.context.close();
  await b.context.close();
  const c = await open(path);
  await until('board reloads from the server', async () => (await shapes(c.page))?.length === n);
  await c.page.click('text=History');
  await c.page.waitForSelector('.history img');
  await c.page.screenshot({ path: 'e2e/out/history.png' });
  await c.context.close();
});
await step('the view stays still when the first shape is drawn on a new board', async () => {
  const { page, context } = await open('/b/' + Array.from({ length: 12 }, () => 'abcdefghjkmnpqrstuvwxyz'[Math.floor(Math.random() * 23)]).join(''));
  await page.waitForTimeout(600);
  await page.evaluate(() => window.plumb.editor.setTool('pen'));
  const view = () => page.evaluate(() => JSON.stringify(window.plumb.editor.camera));
  const before = await view();
  await sketch(page, [[200, 200], [420, 205], [415, 330], [198, 326], [203, 197]]);
  await page.waitForTimeout(300);
  assert.equal(await view(), before);
  await context.close();
});
await step('the explanation page: two boards cut apart, both changed, joined again', async () => {
  const { page, context } = await open('/how', {}, '.pair .kit');
  await page.click('button:text("Cut the cable")');
  await page.evaluate(() => { const [x, y] = window.plumbPair; x.drawing.change('a', { x: 40 }); y.drawing.change('a', { color: 'coral' }); });
  assert.notEqual(...(await page.evaluate(() => window.plumbPair.map((e) => e.drawing.find('a').color))));
  await page.click('button:text("Join them again")');
  const both = await page.evaluate(() => window.plumbPair.map((e) => { const { x, color } = e.drawing.find('a'); return `${x} ${color}`; }));
  assert.deepEqual(both, ['40 coral', '40 coral']);
  await page.locator('.pad canvas').scrollIntoViewIfNeeded();
  const box = await page.locator('.pad canvas').boundingBox();
  await sketch(page, [[box.x + 100, box.y + 80], [box.x + 300, box.y + 84], [box.x + 296, box.y + 220], [box.x + 98, box.y + 216], [box.x + 102, box.y + 78]]);
  assert.match(await page.innerText('.answer .outcome'), /^Box\./);
  await context.close();
});
await step('phone size', async () => {
  const p = await open(path, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await until('shapes load', async () => (await shapes(p.page))?.length > 5);
  await p.page.waitForTimeout(400);
  assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await p.page.screenshot({ path: 'e2e/out/phone.png' });
  await p.page.goto(base + '/');
  await p.page.waitForTimeout(700);
  await p.page.screenshot({ path: 'e2e/out/phone-front.png' });
});
await step('5,000 shapes stay smooth', async () => {
  const p = await open('/');
  const ms = await p.page.evaluate(async () => {
    const { drawing, editor } = window.plumb;
    const kinds = ['rect', 'ellipse', 'diamond', 'note', 'star'];
    drawing.doc.transact(() => {
      for (let i = 0; i < 5000; i++) drawing.add({ id: `n${i}`, kind: kinds[i % 5], x: (i % 100) * 130, y: Math.floor(i / 100) * 130 + 500, w: 100, h: 90, color: 'sky', z: 100 + i, text: `Item ${i}` });
    });
    editor.zoomToFit();
    const times = [];
    for (let i = 0; i < 60; i++) {
      const t = performance.now();
      editor.zoomBy(i % 2 ? 1.02 : 0.98);
      editor['paint']();
      times.push(performance.now() - t);
      await new Promise(requestAnimationFrame);
    }
    return times.sort((x, y) => x - y)[Math.floor(times.length * 0.95)];
  });
  console.log(`    drawing all 5,000 takes ${ms.toFixed(1)} ms per frame (95th percentile)`);
  assert.ok(ms < 50, `too slow: ${ms}`);
  await p.context.close();
});
assert.deepEqual(errors, []);
console.log('All passed, with no errors in the console.');
await browser.close();
process.exit();
