// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import axe from 'axe-core';
import {
  DEFAULT_CATEGORIES_EN,
  defaultCategoriesForLocale,
  defaultFallbackCategory,
} from '../src/core/types.ts';
import {
  checkedDetectorKindsForLocale,
  detectAll,
  detectorKindsForLocale,
  undetectedCategoriesForLocale,
} from '../src/core/detectors.ts';
import { AI_INSTRUCTION_EN, buildClipboardPayload } from '../src/core/clipboard-payload.ts';
import { Persistence } from '../src/core/storage.ts';
import { SAMPLE_TEXT_EN } from '../src/config/sample-text.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';
import { mountRssiBuilder } from '../src/rssi.ts';

const INDEX_HTML = readFileSync('index.html', 'utf8');
const RSSI_HTML = readFileSync('rssi.html', 'utf8');

function loadDom(html: string): void {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(
    document.importNode(parsed.documentElement, true),
    document.documentElement,
  );
}

describe('i18n — moteur pur (Option B et debrayage FR en anglais)', () => {
  it('propose des categories universelles anglaises (Option B) sans SIRET/SIREN/NIR', () => {
    const en = defaultCategoriesForLocale('en');
    expect(en).toStrictEqual(DEFAULT_CATEGORIES_EN);
    expect(en).toContain('PERSON');
    expect(en).toContain('COMPANY');
    expect(en).toContain('PHONE');
    expect(en).not.toContain('SIRET');
    expect(en).not.toContain('SIREN');
    expect(en).not.toContain('NIR');
    expect(defaultFallbackCategory('en')).toBe('OTHER');
    expect(defaultFallbackCategory('fr')).toBe('AUTRE');
  });

  it('debraye SIRET, SIREN et NIR en anglais et mappe TELEPHONE sur PHONE', () => {
    const composite = [
      'Mail: alice@northwind.example',
      'Phone: +44 20 7946 0192',
      'IBAN: DE89 3704 0044 0532 0130 00',
      'SIRET: 12345678200010',
      'SIREN: 404 833 048',
      'NIR: 1 85 12 75 116 001 74',
      'IP: 192.168.10.42',
    ].join('\n');

    const frKinds = new Set(detectAll(composite, { locale: 'fr' }).map((s) => s.kind));
    expect(frKinds.has('SIRET')).toBe(true);
    expect(frKinds.has('SIREN')).toBe(true);
    expect(frKinds.has('NIR')).toBe(true);

    const enSuggestions = detectAll(composite, { locale: 'en' });
    const enKinds = new Set(enSuggestions.map((s) => s.kind));
    expect(enKinds.has('SIRET')).toBe(false);
    expect(enKinds.has('SIREN')).toBe(false);
    expect(enKinds.has('NIR')).toBe(false);
    expect(enKinds.has('EMAIL')).toBe(true);
    expect(enKinds.has('IBAN')).toBe(true);
    expect(enKinds.has('IPV4')).toBe(true);
    expect(enKinds.has('TELEPHONE')).toBe(true);

    const phone = enSuggestions.find((s) => s.kind === 'TELEPHONE');
    expect(phone?.category).toBe('PHONE');
  });

  it('calcule dynamiquement la couverture de detection en anglais (invariant 9)', () => {
    expect(detectorKindsForLocale('en')).toStrictEqual(['EMAIL', 'TELEPHONE', 'IBAN', 'IPV4', 'URL']);
    expect(checkedDetectorKindsForLocale('en')).toStrictEqual(['IBAN']);
    expect(undetectedCategoriesForLocale('en')).toStrictEqual([
      'PERSON',
      'FIRST_NAME',
      'LAST_NAME',
      'COMPANY',
      'ADDRESS',
      'REF',
      'OTHER',
    ]);
  });

  it('fournit une consigne IA anglaise et un exemple anglais synthetique valide', () => {
    const payload = buildClipboardPayload('Hello [PERSON_1]', {
      withInstruction: true,
      locale: 'en',
    });
    expect(payload.startsWith(AI_INSTRUCTION_EN)).toBe(true);

    const sampleFound = detectAll(SAMPLE_TEXT_EN, { locale: 'en' });
    const cats = new Set(sampleFound.map((s) => s.category));
    expect(cats.has('EMAIL')).toBe(true);
    expect(cats.has('PHONE')).toBe(true);
    expect(cats.has('IBAN')).toBe(true);
  });
});

describe('i18n — application principale et accessibilite EN', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    loadDom(INDEX_HTML);
  });

  it('applique setTransientLocale("en") sans rien ecrire en stockage (invariant 3)', () => {
    const persistence = new Persistence({ session: sessionStorage, local: localStorage });
    const app = new AppController({ persistence });
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });

    app.hydrate();
    app.setTransientLocale('en');

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.documentElement.lang).toBe('en');
    expect(document.getElementById('zone1-title')?.textContent).toBe('1. Source text');
  });

  it('bascule en direct FR -> EN, persiste la preference au clic et passe axe-core', async () => {
    const persistence = new Persistence({ session: sessionStorage, local: localStorage });
    const app = new AppController({ persistence });
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });
    app.hydrate();

    const enBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === 'EN');
    expect(enBtn).toBeDefined();
    enBtn?.click();

    expect(document.documentElement.lang).toBe('en');
    expect(document.getElementById('zone1-title')?.textContent).toBe('1. Source text');
    expect(document.getElementById('zone2-title')?.textContent).toBe('2. AI reply');
    expect(document.getElementById('registry-title')?.textContent).toBe('Registry');
    expect(persistence.readPreferences().locale).toBe('en');

    const rssiLink = document.querySelector<HTMLAnchorElement>('a[href*="rssi.html"]');
    expect(rssiLink?.getAttribute('href')).toBe('./rssi.html?lang=en');
    const guideLink = document.querySelector<HTMLAnchorElement>('a[href="./how-it-works.html"]');
    expect(guideLink?.textContent).toBe('How it works');

    const results = await axe.run(document.body, { resultTypes: ['violations'] });
    const readable = results.violations.map((v) => `${v.id} (${String(v.nodes.length)})`);
    expect(readable).toStrictEqual([]);
  });
});

describe('i18n — Espace RSSI (rssi.html) en anglais, zero stockage et axe-core', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    loadDom(RSSI_HTML);
  });

  it('bascule rssi.html en anglais sans ecrire en stockage et reste conforme WCAG 2.2 AA', async () => {
    mountRssiBuilder(document);

    const enBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === 'EN');
    expect(enBtn).toBeDefined();
    enBtn?.click();

    expect(document.documentElement.lang).toBe('en');
    expect(document.querySelector('h1')?.textContent).toBe('Prepare an encrypted CISO reference');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    const toolLink = document.querySelector<HTMLAnchorElement>('a[data-localize-href="./index.html"]');
    expect(toolLink?.getAttribute('href')).toBe('./index.html?lang=en');
    const guideLink = document.querySelector<HTMLAnchorElement>('a[data-tutorial-href="true"]');
    expect(guideLink?.getAttribute('href')).toBe('./how-it-works.html');

    const results = await axe.run(document.body, { resultTypes: ['violations'] });
    const readable = results.violations.map((v) => `${v.id} (${String(v.nodes.length)})`);
    expect(readable).toStrictEqual([]);
  });
});

describe('i18n — page statique anglaise how-it-works.html', () => {
  const HOW_HTML = readFileSync('how-it-works.html', 'utf8');

  it('respecte les memes invariants que tutoriel.html (lang="en", zero URL externe, hierarchie, CSS seul)', () => {
    expect(HOW_HTML).toContain('<html lang="en">');
    expect([...HOW_HTML.matchAll(/https?:\/\/[^\s"'<>]+/gu)].map((m) => m[0])).toStrictEqual([]);
    const scripts = [...HOW_HTML.matchAll(/<script[^>]*src="([^"]+)"/gu)].map((m) => m[1]);
    expect(scripts).toStrictEqual(['/src/tutoriel.ts']);

    const levels = [...HOW_HTML.matchAll(/<h([1-6])[^>]*>/gu)].map((m) => Number(m[1]));
    expect(levels[0]).toBe(1);
    expect(levels.filter((n) => n === 1)).toHaveLength(1);
    for (let i = 1; i < levels.length; i += 1) {
      expect((levels[i] ?? 1) - (levels[i - 1] ?? 1)).toBeLessThanOrEqual(1);
    }

    expect(HOW_HTML).toContain('href="./index.html?lang=en#exemple"');
    expect(HOW_HTML).toContain('href="./rssi.html?lang=en"');
    expect(HOW_HTML).toContain('href="./tutoriel.html"');

    const mainEntry = readFileSync('src/main.ts', 'utf8');
    expect(mainEntry).toContain('setSourceText(SAMPLE_TEXT_EN)');
  });

  it('ne presente aucune violation WCAG 2.2 AA sous axe-core', async () => {
    loadDom(HOW_HTML);
    const results = await axe.run(document.body, { resultTypes: ['violations'] });
    const readable = results.violations.map((v) => `${v.id} (${String(v.nodes.length)})`);
    expect(readable).toStrictEqual([]);
  });
});
