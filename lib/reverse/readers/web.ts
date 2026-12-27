import type { Scan } from '../scan';
import { BEHAVIOUR_RULES } from './js';
import { scanRules, type Rule } from './scanText';

const HTML_REFS: Rule[] = [
  { kind: 'html_ref', re: /<script[^>]*\ssrc=["']([^"']+)["']/gi, pick: (m) => m[1], max: 300 },
  { kind: 'html_ref', re: /<link[^>]*\shref=["']([^"']+)["']/gi, pick: (m) => m[1], max: 300 },
  { kind: 'html_ref', re: /<a[^>]*\shref=["']([^"']+)["']/gi, pick: (m) => m[1], max: 300 },
  { kind: 'html_ref', re: /<form[^>]*\saction=["']([^"']+)["']/gi, pick: (m) => m[1], max: 100 },
];

const CSS_RULES: Rule[] = [
  { kind: 'css_ref', re: /url\(\s*["']?([^"')\s]+)/gi, pick: (m) => m[1], max: 300 },
  { kind: 'css_ref', re: /@import\s+(?:url\()?["']([^"']+)/gi, pick: (m) => m[1], max: 100 },
  { kind: 'css_font', re: /font-family:\s*([^;}]{1,160})/gi, pick: (m) => String(m[1]).trim(), max: 100 },
  { kind: 'css_var', re: /(--[\w-]{1,80})\s*:/g, pick: (m) => m[1], max: 200 },
];

/** An HTML entry point: the files it loads, and the behaviour of any inline script. */
export function readHtml(scan: Scan, file: string, text: string): void {
  scanRules(scan, file, text, [...HTML_REFS, ...BEHAVIOUR_RULES], 'html: references and inline script scan');
}

/** A stylesheet: what it loads (url, import), the fonts and the custom properties it sets. */
export function readCss(scan: Scan, file: string, text: string): void {
  scanRules(scan, file, text, CSS_RULES, 'css: reference, font and variable scan');
}
