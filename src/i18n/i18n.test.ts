import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isLang, language, languageChoices, LANGS, PREFIXED_LANGS } from './languages';
import {
	chapterSlug,
	contentsPath,
	ebookPath,
	homePath,
	isInBook,
	legalPath,
	notFoundPath,
	offlinePath,
	pagePath,
	routeOf,
	routeParam,
} from './routes';
import { formatNumber, joinCredit, listSeparator, UI } from './ui';

describe('languages', () => {
	it('has thirteen languages, German first, Hebrew and Persian right to left', () => {
		expect(LANGS).toHaveLength(13);
		expect(LANGS[0]).toBe('de');
		expect(language('he').dir).toBe('rtl');
		expect(LANGS.filter((lang) => language(lang).dir === 'rtl')).toEqual(['he', 'fa']);
	});

	it('recognizes language codes', () => {
		expect(isLang('ja')).toBe(true);
		expect(isLang('jp')).toBe(false);
		expect(isLang(undefined)).toBe(false);
	});

	it('offers every language in its own name, linking to the page in it', () => {
		const alternates = Object.fromEntries(LANGS.map((lang) => [lang, `/${lang}/x/`])) as Record<
			(typeof LANGS)[number],
			string
		>;
		const choices = languageChoices(alternates, 'he');
		expect(choices).toHaveLength(13);
		expect(choices.find((choice) => choice.current)).toEqual({
			code: 'he',
			lang: 'he',
			name: 'עברית',
			href: '/he/x/',
			current: true,
		});
		expect(choices.find((choice) => choice.lang === 'zh-Hans')?.name).toBe('中文');
		expect(choices.find((choice) => choice.lang === 'fa')?.name).toBe('فارسی');
	});

	it('prefixes every language but German', () => {
		expect(PREFIXED_LANGS).toHaveLength(12);
		expect(PREFIXED_LANGS).not.toContain('de');
	});
});

describe('routes', () => {
	it('gives the contents its own page and the parts their anchors', () => {
		expect(contentsPath('de')).toBe('/inhalt/');
		expect(contentsPath('ja')).toBe('/ja/contents/');
		expect(chapterSlug('Organisation & Ausbildung', 'de')).toBe('organisation-und-ausbildung');
		expect(chapterSlug('Körperliches Training', 'de')).toBe('koerperliches-training');
		expect(chapterSlug('Einführung', 'de')).toBe('einfuehrung');
		expect(chapterSlug('Weapons & Tools', 'ja')).toBe('weapons-and-tools');
		expect(chapterSlug('The Legacy of the Ninja', 'en')).toBe('the-legacy-of-the-ninja');
	});

	it('keeps German at the root and prefixes the other languages', () => {
		expect(homePath('de')).toBe('/');
		expect(homePath('zh')).toBe('/zh/');
		expect(pagePath('de', 'abhaertung')).toBe('/abhaertung/');
		expect(pagePath('en', 'toughening-up')).toBe('/en/toughening-up/');
		expect(pagePath('he', 'toughening-up')).toBe('/he/toughening-up/');
	});

	it('turns a path into the param of a rest route', () => {
		expect(routeParam('/abhaertung/')).toBe('abhaertung');
		expect(routeParam('/en/toughening-up/')).toBe('en/toughening-up');
	});

	it('gives the 404 page its own route', () => {
		expect(isInBook('notFoundPage')).toBe(false);
		expect(isInBook('kamaePage')).toBe(true);
		expect(routeOf('de', 'nicht-gefunden', 'notFoundPage')).toBe(notFoundPath('de'));
		expect(routeOf('ko', 'not-found', 'notFoundPage')).toBe('/ko/404/');
		expect(routeOf('ko', 'kamae', 'kamaePage')).toBe('/ko/kamae/');
	});

	it('gives every language its offline page, below its prefix', () => {
		expect(offlinePath('de')).toBe('/offline/');
		expect(offlinePath('he')).toBe('/he/offline/');
		expect(offlinePath('fa')).toBe('/fa/offline/');
	});

	it('serves the service worker no-cache in nginx', () => {
		const conf = fs.readFileSync('nginx.conf', 'utf8');
		const sw = /location = \/sw\.js \{([^}]*)\}/.exec(conf)?.[1];
		expect(sw).toContain('Cache-Control "no-cache, no-store, must-revalidate"');
		expect(sw).toContain('X-Content-Type-Options "nosniff"');
	});

	it('serves the 404 page of every prefixed language in nginx', () => {
		const conf = fs.readFileSync('nginx.conf', 'utf8');
		const langs = /location ~ \^\/\(\?<lang>([a-z|]+)\)\//.exec(conf)?.[1]?.split('|');
		expect(langs?.toSorted()).toEqual([...PREFIXED_LANGS].toSorted());
	});

	it('gives every language its legal pages, below its own prefix', () => {
		expect(legalPath('de', 'imprint')).toBe('/impressum/');
		expect(legalPath('de', 'privacy')).toBe('/datenschutz/');
		expect(legalPath('en', 'imprint')).toBe('/en/imprint/');
		expect(legalPath('ja', 'privacy')).toBe('/ja/privacy/');
	});

	it('gives every language the ebook’s page at the URLs the book prints', () => {
		expect(ebookPath('de')).toBe('/buch/');
		expect(ebookPath('en')).toBe('/en/book/');
		expect(ebookPath('ja')).toBe('/ja/book/');
	});
});

describe('UI strings', () => {
	it('has every string in every language', () => {
		const keys = Object.keys(UI.de).toSorted();
		for (const lang of LANGS) expect(Object.keys(UI[lang]).toSorted(), lang).toEqual(keys);
	});

	it('uses the plural rules of the language', () => {
		expect(UI.de.sectionCount(1)).toBe('1 Abschnitt');
		expect(UI.de.sectionCount(5)).toBe('5 Abschnitte');
		expect(UI.ru.sectionCount(1)).toBe('1 раздел');
		expect(UI.ru.sectionCount(3)).toBe('3 раздела');
		expect(UI.ru.sectionCount(11)).toBe('11 разделов');
		expect(UI.ru.credit(1999, 9, 76)).toBe('С 1999 года. 9 частей, 76 статей.');
	});

	it('writes Persian with Persian letters and digits (kogakure-texts STYLE.md 10)', () => {
		// The functions with a title get a Persian one, the others counts
		const titled = new Set(['backTo', 'readTitle']);
		const strings = Object.entries(UI.fa).map(([key, value]) =>
			typeof value === 'function'
				? (value as (...args: unknown[]) => string)(
						...(titled.has(key) ? ['کامائه'] : [1999, 10, 76])
					)
				: value
		);
		for (const text of strings) {
			// Arabic ي ك ى ة, Latin and Arabic-Indic digits, direction marks
			expect(text).not.toMatch(/[يكىة0-9٠-٩\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
			// A zero-width non-joiner never beside a space
			expect(text).not.toMatch(/ \u200c|\u200c /u);
		}
		expect(UI.fa.credit(1999, 10, 76)).toBe('از سال ۱۹۹۹ میلادی. ۱۰ قسمت، ۷۶ مقاله.');
		expect(UI.fa.minutes(3)).toBe('۳ دقیقه');
	});

	it('sets numbers in the digits of the text', () => {
		expect(formatNumber('fa', 1999)).toBe('۱۹۹۹');
		expect(formatNumber('fa', 760)).toBe('۷۶۰');
		for (const lang of LANGS.filter((l) => l !== 'fa'))
			expect(formatNumber(lang, 1999)).toBe('1999');
	});
});

describe('credit lines', () => {
	it('joins with the comma of the language', () => {
		expect(joinCredit('de', ['Kapitel 1', '10 Artikel'])).toBe('Kapitel 1, 10 Artikel');
		expect(joinCredit('ja', ['第1章', '全10編'])).toBe('第1章、全10編');
		expect(joinCredit('fa', ['فصل ۱', '۱۰ مقاله'])).toBe('فصل ۱، ۱۰ مقاله');
		expect(listSeparator('fa')).toBe('، ');
		expect(listSeparator('de')).toBe(', ');
	});

	it('counts articles by the plural rules of the language', () => {
		expect(UI.en.articleCount(1)).toBe('1 article');
		expect(UI.ru.articleCount(3)).toBe('3 статьи');
		expect(UI.ru.articleCount(5)).toBe('5 статей');
	});
});
