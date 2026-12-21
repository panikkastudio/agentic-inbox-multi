// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Shared HTML escaping, entity decoding, and HTML-to-plain-text utilities.
 *
 * Used by both the Worker (`workers/lib/email-helpers.ts`) and the frontend
 * (`app/lib/utils.ts`) so quoted replies, forwards, and plain-text extraction
 * behave identically everywhere.
 */

const NAMED_HTML_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "\u2013",
	mdash: "\u2014",
	lsquo: "\u2018",
	rsquo: "\u2019",
	ldquo: "\u201C",
	rdquo: "\u201D",
	hellip: "\u2026",
	copy: "\u00A9",
	reg: "\u00AE",
	trade: "\u2122",
	bull: "\u2022",
};

function isValidCodePoint(codePoint: number): boolean {
	return (
		Number.isInteger(codePoint) &&
		codePoint > 0 &&
		codePoint <= 0x10ffff &&
		!(codePoint >= 0xd800 && codePoint <= 0xdfff)
	);
}

/**
 * Escape all five OWASP-recommended HTML special characters in plain text.
 * Safe for use in both text content and attribute contexts.
 */
export function escapeHtml(text: string): string {
	if (!text) return "";
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Decode common named, decimal, and hexadecimal HTML entities in a single pass.
 * Single-pass replacement prevents double-decoding sequences like `&amp;lt;`.
 */
export function decodeHtmlEntities(text: string): string {
	if (!text) return "";
	return text.replace(
		/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
		(match, dec: string | undefined, hex: string | undefined, named: string | undefined) => {
			if (dec !== undefined) {
				const codePoint = Number.parseInt(dec, 10);
				return isValidCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
			}
			if (hex !== undefined) {
				const codePoint = Number.parseInt(hex, 16);
				return isValidCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
			}
			if (named !== undefined) {
				return NAMED_HTML_ENTITIES[named.toLowerCase()] ?? match;
			}
			return match;
		},
	);
}

/**
 * Convert HTML (or plain text) into readable plain text.
 *
 * - Removes `<style>`, `<script>`, and HTML comments.
 * - Preserves paragraph and line breaks across `<p>`, `<br>`, `<div>`, `<li>`,
 *   `<blockquote>`, headings, and table rows instead of collapsing everything
 *   into a single space-separated line.
 * - Decodes HTML entities AFTER stripping tags so encoded text like `&lt;b&gt;`
 *   is never treated as an HTML tag and callers re-escaping with `escapeHtml()`
 *   will not double-escape entities.
 */
export function stripHtmlToText(html: string): string {
	if (!html) return "";

	const withoutTags = html
		.replace(/\r\n?/g, "\n")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
		.replace(/<!--[\s\S]*?-->/g, "")
		// Gmail represents blank lines between paragraphs as <div><br></div>
		.replace(/<div\b[^>]*>\s*<br\s*\/?>\s*<\/div>/gi, "\n\n")
		// Adjacent line-level block elements should produce a single newline, not a blank line
		.replace(/<\/(div|li|tr)>\s*<(div|li|tr)\b[^>]*>/gi, "\n")
		// Paragraph-level and section block boundaries
		.replace(/<hr\b[^>]*>/gi, "\n\n")
		.replace(/<\/?(?:p|h[1-6]|blockquote|ul|ol|pre|table)\b[^>]*>/gi, "\n\n")
		// Line-level block boundaries
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/?(?:div|li|tr)\b[^>]*>/gi, "\n")
		// Keep adjacent table cells separated by a space
		.replace(/<\/t[dh]>/gi, " ")
		// Strip remaining inline tags without injecting spaces around punctuation
		.replace(/<[^>]+>/g, "");

	return decodeHtmlEntities(withoutTags)
		.replace(/[ \t\u00A0]+/g, " ")
		.replace(/ *\n */g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}
