import { createRequire } from 'node:module';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const url = process.env.CAPTURE_URL;
const output = process.env.CAPTURE_DIR;
if (!url || !output) {
  console.error('Set CAPTURE_URL and CAPTURE_DIR.');
  process.exit(1);
}

mkdirSync(output, { recursive: true });

const runtime = join(process.env.HOME || '/root', '.local/share/omgithub-playwright');
const require = createRequire(join(runtime, 'package.json'));
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (error) {
  console.error(`Capture script defect: Playwright is unavailable: ${error.message}`);
  process.exit(1);
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: '/usr/bin/chromium',
    timeout: 30000,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
} catch (error) {
  console.error(`Temporary browser infrastructure failure: ${error.message}`);
  process.exit(75);
}

try {
  for (const [name, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      isMobile: name === 'mobile',
      hasTouch: name === 'mobile'
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);

    const pageErrors = [];
    const badResponses = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) {
        const requestUrl = response.url();
        if (requestUrl.startsWith(new URL(url).origin)) badResponses.push(`${response.status()} ${requestUrl}`);
      }
    });

    let response;
    try {
      response = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
    } catch (error) {
      throw Object.assign(new Error(`Temporary navigation failure: ${error.message}`), { exitCode: 75 });
    }

    if (!response || !response.ok()) {
      const status = response?.status() || 0;
      const transient = status === 0 || [408, 429, 500, 502, 503, 504].includes(status);
      throw Object.assign(new Error(`Navigation returned HTTP ${status || 'no response'}`), { exitCode: transient ? 75 : 1 });
    }

    await page.waitForSelector('body', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.fonts?.status === 'loaded', null, { timeout: 30000 });

    const begin = page.locator('#begin');
    if (await begin.count() && await begin.isVisible()) await begin.click({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(1200);

    const renderState = await page.evaluate(() => {
      const canvas = document.querySelector('#c');
      const rect = canvas?.getBoundingClientRect?.();
      return {
        title: document.title,
        canvas: !!canvas,
        canvasWidth: canvas?.width || 0,
        canvasHeight: canvas?.height || 0,
        bodyText: document.body?.innerText?.trim().length || 0
      };
    }).catch(error => { throw Object.assign(new Error(`Rendering check defect: ${error.message}`), { exitCode: 1 }); });

    if (!renderState.canvas || renderState.canvasWidth === 0 || renderState.canvasHeight === 0 || renderState.bodyText === 0) {
      throw Object.assign(new Error(`Rendering defect: expected canvas and visible app content (${JSON.stringify(renderState)})`), { exitCode: 1 });
    }

    const screenshot = join(output, `final-${name}.png`);
    try {
      await page.screenshot({ path: screenshot, fullPage: true, timeout: 30000 });
    } catch (error) {
      const transient = error.name === 'TimeoutError' || !browser.isConnected();
      throw Object.assign(new Error(`Screenshot failure: ${error.message}`), { exitCode: transient ? 75 : 1 });
    }

    if (!existsSync(screenshot) || statSync(screenshot).size < 1000) {
      throw Object.assign(new Error(`Rendering defect: screenshot is missing or blank (${screenshot})`), { exitCode: 1 });
    }

    if (pageErrors.length) {
      throw Object.assign(new Error(`Rendering defect: page errors: ${pageErrors.join('; ')}`), { exitCode: 1 });
    }
    if (badResponses.length) {
      const temporary = badResponses.some(value => /^(408|429|500|502|503|504) /.test(value));
      throw Object.assign(new Error(`Navigation/rendering response failures: ${badResponses.join('; ')}`), { exitCode: temporary ? 75 : 1 });
    }

    await context.close();
    console.log(`Captured ${name}: ${screenshot}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
} finally {
  await browser.close().catch(error => {
    console.error(`Browser close failure: ${error.message}`);
    process.exitCode ||= 75;
  });
}
