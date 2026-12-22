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
    const [hourText, minute] = time.split(':');
    const hour = Number(hourText);
    const displayHour = hour % 12 || 12;
    const meridiem = hour >= 12 ? 'PM' : 'AM';
    const labels = [time, `${displayHour}:${minute} ${meridiem}`, `${displayHour}:${minute}${String.fromCharCode(160)}${meridiem}`];
    const timeIndex = labels.map(label => text.indexOf(label)).find(index => index >= 0) ?? -1;
    if (timeIndex < 0) continue;
    const nearby = text.slice(timeIndex, timeIndex + 1500);
    const airlineIndex = nearby.search(new RegExp(airline, 'i'));
    if (airlineIndex < 0) continue;
    const fromAirline = nearby.slice(airlineIndex, airlineIndex + 800);
    const priceMatches = [...fromAirline.matchAll(/(?:€|EUR)\s*([0-9][0-9., ]*)|([0-9][0-9., ]*)\s*(?:€|EUR)/gi)];
    if (!priceMatches.length) continue;
    const raw = priceMatches.map(m => (m[1] || m[2] || '').replace(/[ .]/g, '').replace(',', '.'))[0];
    const price = Number(raw);
    if (Number.isFinite(price)) rows.push({ time, airline, price });
  }
  return rows;
}

async function handleConsent(page) {
  const scroll = page.getByRole('button', { name: /Scroll to choose|Zum Auswählen scrollen/i });
  if (await scroll.count()) {
    await scroll.first().click().catch(() => {});
    await page.waitForTimeout(1_000);
  }
  const accept = page.getByRole('button', { name: /Accept all|Alle akzeptieren/i });
  if (await accept.count()) {
    await accept.first().click().catch(() => {});
    await page.waitForTimeout(2_500);
  }
}

async function configureSearch(page, activeConfig) {
  const from = page.getByRole('combobox', { name: /Where from/i }).first();
  await from.waitFor({ state: 'visible', timeout: 15_000 });
  await from.fill('Cologne Bonn');
  await page.waitForTimeout(700);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);

  const to = page.getByRole('combobox', { name: /Where to/i }).first();
  await to.waitFor({ state: 'visible', timeout: 15_000 });
  await to.fill('Palma de Mallorca');
  await page.waitForTimeout(700);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);

  const [departureYear, departureMonth, departureDay] = activeConfig.departureDate.split('-');
  const [returnYear, returnMonth, returnDay] = activeConfig.returnDate.split('-');
  await page.getByLabel('Departure', { exact: true }).first().fill(`${departureMonth}/${departureDay}/${departureYear}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await page.getByLabel('Return', { exact: true }).first().fill(`${returnMonth}/${returnDay}/${returnYear}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);

  const done = page.getByRole('button', { name: 'Done', exact: true });
  if (await done.count()) await done.first().click().catch(() => {});
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.waitForTimeout(90_000);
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
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Europe/Berlin' });
    const page = await context.newPage();
    const response = await page.goto(activeConfig.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (!response || !response.ok()) {
      throw new Error(`Google Flüge ist nicht erreichbar (HTTP ${response?.status() || 'keine Antwort'}).`);
    }
    await handleConsent(page);
    await configureSearch(page, activeConfig);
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
