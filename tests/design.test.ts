import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every size, distance, line, font and colour on the screens is one of the names at the top of styles.css. A value
 * of its own is how screens drift apart, so this fails on one: use the nearest name, or change what the name stands for.
 */
const file = fs.readFileSync('web/src/styles.css', 'utf8');
const plain = file.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = plain.slice(plain.indexOf('* { box-sizing'));

/** Every declaration of these properties, as [property, value]. */
function declared(properties: RegExp): Array<[string, string]> {
  return [...rules.matchAll(/(?<=[{;\s])([a-z-]+):\s*([^;{}]+)/g)].filter((match) => properties.test(match[1]!)).map((match) => [match[1]!, match[2]!.trim()]);
}
const outside = (properties: RegExp, allowed: (value: string) => boolean) => declared(properties).filter(([, value]) => !allowed(value)).map((pair) => pair.join(': '));

describe('the design', () => {
  it('takes distances from the spacing scale', () => {
    expect(outside(/^(padding|margin|gap)(-(top|right|bottom|left))?$/, (value) => !/\d(rem|px)/.test(value))).toEqual([]);
  });

  it('takes text sizes, line heights and fonts from the type scale', () => {
    expect(outside(/^font-size$/, (value) => /^var\(--text-\w+\)$|^[\d.]+em$|^inherit$/.test(value))).toEqual([]);
    expect(outside(/^line-height$/, (value) => /^var\(--leading-\w+\)$/.test(value))).toEqual([]);
    expect(outside(/^font-family$/, (value) => /^var\(--(head|body|mono)\)$|^inherit$/.test(value))).toEqual([]);
    expect(outside(/^font-weight$/, (value) => ['400', '500', '600', '700'].includes(value))).toEqual([]);
  });

  it('takes lines from three widths and colours from the palette', () => {
    expect(outside(/^border(-(top|right|bottom|left))?$/, (value) => !/\d(px|rem)/.test(value))).toEqual([]);
    expect(outside(/^(color|background|background-color|border|border-color|outline|fill|stroke)$/, (value) => !/#[0-9a-f]{3,8}\b/i.test(value))).toEqual([]);
  });

  it('keeps the scales short, and leaves sizes out of the components', () => {
    const names = (prefix: string) => new Set([...file.matchAll(new RegExp(`--${prefix}-(\\w+):`, 'g'))].map((match) => match[1])).size;
    expect([names('text'), names('space'), names('leading'), names('edge')]).toEqual([6, 7, 4, 3]);
    for (const name of fs.readdirSync('web/src').filter((one) => one.endsWith('.tsx'))) {
      for (const match of fs.readFileSync(path.join('web/src', name), 'utf8').matchAll(/style=\{\{([^}]*)\}/g)) expect(match[1], name).not.toMatch(/\b(font\w*|padding\w*|margin\w*|gap|color):\s*['"\d]/);
    }
  });
});
