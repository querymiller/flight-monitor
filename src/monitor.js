import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await fs.readFile(path.join(root, 'config.json'), 'utf8'));

export function detectAccessBlock(text) {
  const normalized = text.toLowerCase();
  return /(captcha|unusual traffic|automated access|zugriff.*blockiert|robot check|not a robot)/i.test(normalized);
}

export function parseFlightRows(pageText, airline, times) {
  const text = pageText.replace(/\r/g, '\n');
  const rows = [];
  for (const time of times) {
    const escapedTime = time.replace(':', '\\:');
    const timeIndex = text.indexOf(time);
    if (timeIndex < 0) continue;
    const nearby = text.slice(Math.max(0, timeIndex - 500), timeIndex + 1500);
    if (!new RegExp(airline, 'i').test(nearby)) continue;
    const priceMatches = [...nearby.matchAll(/(?:€|EUR)\s*([0-9][0-9., ]*)|([0-9][0-9., ]*)\s*(?:€|EUR)/gi)];
    if (!priceMatches.length) continue;
    const raw = priceMatches.map(m => (m[1] || m[2] || '').replace(/[ .]/g, '').replace(',', '.'))[0];
    const price = Number(raw);
    if (Number.isFinite(price)) rows.push({ time, airline, price });
  }
  return rows;
}

async function readState(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { runs: [], flights: {} };
    throw error;
  }
}

async function saveState(file, state) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export async function monitor({ headless = true, configOverride = null } = {}) {
  const activeConfig = configOverride || config;
  const dataFile = path.join(root, 'data', 'history.json');
  let browser;
  try {
    browser = await chromium.launch({ headless });
  } catch (error) {
    throw new Error(`Browser konnte nicht gestartet werden. Führen Sie 'npx playwright install chromium' aus. (${error.message})`);
  }

  try {
    const context = await browser.newContext({ locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const page = await context.newPage();
    const response = await page.goto(activeConfig.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (!response || !response.ok()) {
      throw new Error(`Google Flüge ist nicht erreichbar (HTTP ${response?.status() || 'keine Antwort'}).`);
    }
    const scrollToChoose = page.getByRole('button', {
      name: /Scroll to choose|Zum Auswählen scrollen/i
    });
    if (await scrollToChoose.isVisible().catch(() => false)) {
      await scrollToChoose.click();
      await page.waitForTimeout(1_500);
    }
    if (!await page.getByRole('button', { name: /Alle akzeptieren|Accept all/i }).isVisible().catch(() => false)) {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(1_500);
    }

    const acceptConsent = page.getByRole('button', {
      name: /Alle akzeptieren|Accept all/i
    });
    if (await acceptConsent.isVisible().catch(() => false)) {
      await acceptConsent.click();
      await page.waitForTimeout(2_000);
    }
    await page.waitForTimeout(10_000);
    const text = await page.locator('body').innerText();
    if (detectAccessBlock(text)) {
      throw new Error('Google Flüge hat einen CAPTCHA-/Bot-Schutz erkannt. Kein Zugriffsschutz wurde umgangen.');
    }

    const found = parseFlightRows(text, activeConfig.airline, activeConfig.times);
    const missing = activeConfig.times.filter(time => !found.some(f => f.time === time));
    if (missing.length) {
      await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
      await fs.writeFile(path.join(root, 'test-results', 'page-text.txt'), text, 'utf8');
      await page.screenshot({ path: path.join(root, 'test-results', 'page.png'), fullPage: true }).catch(() => {});
      throw new Error(`Gewünschte ${activeConfig.airline}-Verbindungen nicht gefunden: ${missing.join(', ')} Uhr. Seitentext wurde unter test-results/page-text.txt gespeichert.`);
    }

    const state = await readState(dataFile);
    const timestamp = new Date().toISOString();
    const changes = [];
    const flights = {};
    for (let i = 0; i < activeConfig.times.length; i++) {
      const time = activeConfig.times[i];
      const flight = found.find(f => f.time === time);
      const key = time.replace(':', '-');
      const previous = state.flights?.[key]?.price;
      if (previous !== undefined && previous !== flight.price) {
        changes.push({ time, previousPrice: previous, price: flight.price, timestamp });
      }
      flights[key] = { time, airline: flight.airline, price: flight.price, timestamp, baselineEuro: activeConfig.baselinePerFlightEuro[i] };
    }
    state.runs.push({ timestamp, flights: Object.values(flights), changes });
    state.flights = { ...state.flights, ...flights };
    await saveState(dataFile, state);
    return { timestamp, flights: Object.values(flights), changes };
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  monitor().then(result => {
    console.log(JSON.stringify(result, null, 2));
  }).catch(error => {
    console.error(`Fehler: ${error.message}`);
    process.exitCode = 1;
  });
}
