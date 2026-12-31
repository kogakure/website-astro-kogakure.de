/**
 * Subsets the site's fonts to WOFF2 in public/fonts/ and writes the font
 * manifest (src/lib/fonts/manifest.json), from which BaseLayout writes the
 * @font-face rules. Like the images, the result is committed: Coolify only
 * sees this repo. Runs after every content import (pnpm import:content).
 *
 *   Latin, Cyrillic, Hebrew   one file per script and face, shared by all
 *                             languages: the script's base range plus every
 *                             character of that script in the texts
 *   Persian                   the same, but declared on Persian pages only
 *   Japanese, Chinese, Korean per language, exactly the characters the texts
 *                             and UI strings use, in slices: the homepage's
 *                             characters first, the rest by how many pages
 *                             use them, so a page loads only the slices it
 *                             sets (unicode-range). The bold files only hold
 *                             what is set in bold (titles, headings, strong)
 *   Yuji Syuku                per language: the name plates; per page its
 *                             own plate term and the kanji of its margin
 *                             glosses
 *
 * The sources are the OFL fonts of google/fonts at a pinned commit, checked
 * by SHA-256 and cached in .cache/fonts/ (git-ignored). Their licences go to
 * public/fonts/licenses/.
 *
 * Usage: pnpm fonts [--force]
 */
import fs from 'node:fs';
import path from 'node:path';
import { entireMetricsCollection } from '@capsizecss/metrics/entireMetricsCollection';
import { fromBuffer } from '@capsizecss/unpack';
import subsetFont from 'subset-font';
import { COMMIT, load, sha256, source, SOURCES, type SourceKey } from './font-sources.ts';
import { LANGS, type Lang } from '../src/i18n/languages.ts';
import { PLATE_TEXT } from '../src/lib/book/plates.ts';
import type { Fallback, FontFile, FontManifest } from '../src/lib/fonts/fonts.ts';
import { characters, CJK, languageText, textHash } from '../src/lib/fonts/text.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public/fonts');
const LICENSES = path.join(OUT, 'licenses');
const MANIFEST = path.join(ROOT, 'src/lib/fonts/manifest.json');
const force = process.argv.includes('--force');

/** The licence of each font directory */
const LICENSE_FILES = {
	sourceserif4: '5f94c3fd3a23131a417ab5a0c8452de57e70c3cfb9f604d88241f7065ebf9fd9',
	ibmplexmono: '7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da',
	frankruhllibre: '4e9720b2544d946737e7dfe0027a62c23c7247f0144f08bc437cdcc2e6a7d828',
	notonaskharabic: 'a7a5a25eb188bf1cd96982030d53e23c33485c69b1044a562254226857ee13af',
	shipporimincho: '41fba056279be5f45ff9a99e44b7b53897b42732f5806d8e666e0ab49ac6bd38',
	yujisyuku: 'ef7c85c72ae94381c8bc4832ae4e6fbabdeafa2bb8a31313cd75dce95a690256',
	notoserifsc: '5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6',
	notoserifkr: '5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6',
} as const;

// ----------------------------------------------------------------- ranges

type Range = [number, number];

/**
 * Digits and punctuation are their own subset: the pages of the other
 * scripts (Cyrillic, Hebrew, Persian, CJK) set them in Source Serif 4 too, but no
 * Latin letters
 */
const CORE: Range[] = [
	[0x20, 0x40],
	[0x5b, 0x60],
	[0x7b, 0x7e],
	[0xa0, 0xa0],
	[0xa7, 0xa7],
	[0xab, 0xab],
	[0xb7, 0xb7],
	[0xbb, 0xbb],
	[0x2010, 0x2027],
	[0x2030, 0x203a],
	[0x20ac, 0x20ac],
	[0x2116, 0x2116],
	[0x2122, 0x2122],
	[0x2212, 0x2212],
];
const inCore = (cp: number) => CORE.some(([from, to]) => cp >= from && cp <= to);
const inBasic = (cp: number) => (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);

const SCRIPTS = {
	core: { base: CORE, test: /(?!)/u },
	/** The basic letters on their own: Russian sets Roman numerals, Chinese romaji */
	basic: {
		base: [
			[0x41, 0x5a],
			[0x61, 0x7a],
		],
		test: /(?!)/u,
	},
	latin: {
		base: [
			[0xa1, 0xff],
			[0x131, 0x131],
			[0x152, 0x153],
			[0x2c6, 0x2c6],
			[0x2dc, 0x2dc],
		],
		test: /[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
	},
	cyrillic: { base: [[0x400, 0x45f]], test: /\p{Script=Cyrillic}/u },
	hebrew: {
		base: [
			[0x591, 0x5f4],
			[0xfb1d, 0xfb4f],
		],
		test: /\p{Script=Hebrew}/u,
	},
	/**
	 * Persian: its alphabet, the vowel marks, Persian digits (the list
	 * markers are generated, not in the texts), its punctuation and the
	 * zero-width non-joiner
	 */
	arabic: {
		base: [
			[0x60c, 0x60c],
			[0x61b, 0x61b],
			[0x61f, 0x61f],
			[0x621, 0x63a],
			[0x640, 0x655],
			[0x66b, 0x66c],
			[0x670, 0x670],
			[0x67e, 0x67e],
			[0x686, 0x686],
			[0x698, 0x698],
			[0x6a9, 0x6a9],
			[0x6af, 0x6af],
			[0x6c0, 0x6c0],
			[0x6cc, 0x6cc],
			[0x6f0, 0x6f9],
			[0x200c, 0x200d],
		],
		test: /[\p{Script_Extensions=Arabic}\u200c\u200d]/u,
	},
} as const satisfies Record<string, { base: Range[]; test: RegExp }>;

type Script = keyof typeof SCRIPTS;

const expand = (ranges: readonly (readonly [number, number])[]) =>
	ranges.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i));

const hex = (n: number) => n.toString(16).toUpperCase();

/** Code points as a unicode-range value, runs joined */
function unicodeRange(codePoints: number[]): string {
	const sorted = [...new Set(codePoints)].toSorted((a, b) => a - b);
	const parts: string[] = [];
	for (let i = 0; i < sorted.length; i++) {
		const start = sorted[i]!;
		let end = start;
		while (sorted[i + 1] === end + 1) end = sorted[++i]!;
		parts.push(start === end ? `U+${hex(start)}` : `U+${hex(start)}-${hex(end)}`);
	}
	return parts.join(',');
}

const parseRange = (range: string): Range[] =>
	range.split(',').map((part) => {
		const [from, to = from] = part.slice(2).split('-');
		return [parseInt(from!, 16), parseInt(to, 16)];
	});

const codePointsOf = (chars: Iterable<string>) => [...chars].map((c) => c.codePointAt(0)!);

// ----------------------------------------------------------------- faces

interface Face {
	family: string;
	source: SourceKey;
	style?: 'normal' | 'italic';
	/** One weight, or the range of a variable font */
	weight: number | [number, number];
	/** Variable fonts: pin or limit the axes */
	axes?: Record<string, number | { min: number; max: number }>;
	/**
	 * OpenType features to keep; the rest go, with the glyphs only they
	 * reach (Source Serif's small caps, fractions, figure sets)
	 */
	features?: string[];
}

const TEXT_FEATURES = ['kern', 'liga', 'clig', 'calt', 'ccmp', 'locl', 'mark', 'mkmk', 'rlig'];

/** Persian: the joining forms of the letters and the mirrored brackets of right to left */
const ARABIC_FEATURES = [...TEXT_FEATURES, 'isol', 'init', 'medi', 'fina', 'rtlm'];

/** CJK: vertical forms for the plates, and the spacing browsers apply (text-spacing-trim) */
const CJK_FEATURES = [
	...TEXT_FEATURES,
	'vert',
	'vrt2',
	'vkna',
	'vkrn',
	'chws',
	'vchw',
	'halt',
	'vhal',
];

/**
 * Source Serif 4 upright keeps its optical sizes from text (20) up to
 * display (60): the large headings take the display cut. The italic sets
 * text only (the lede, terms) and is pinned to the text size and 400
 */
const LATIN_FACES: Face[] = [
	{
		family: 'Source Serif 4',
		source: 'serif',
		weight: [400, 700],
		axes: { wght: { min: 400, max: 700 }, opsz: { min: 20, max: 60 } },
		features: TEXT_FEATURES,
	},
	{
		family: 'Source Serif 4',
		source: 'serifItalic',
		style: 'italic',
		weight: 400,
		axes: { wght: 400, opsz: 20 },
		features: TEXT_FEATURES,
	},
	{ family: 'IBM Plex Mono', source: 'mono', weight: 400, features: TEXT_FEATURES },
	{
		family: 'IBM Plex Mono',
		source: 'monoItalic',
		style: 'italic',
		weight: 400,
		features: TEXT_FEATURES,
	},
	{ family: 'IBM Plex Mono', source: 'monoMedium', weight: 500, features: TEXT_FEATURES },
];

const SCRIPT_FACES: Record<Script, Face[]> = {
	core: LATIN_FACES,
	basic: LATIN_FACES,
	latin: LATIN_FACES,
	cyrillic: LATIN_FACES,
	hebrew: [
		{
			family: 'Frank Ruhl Libre',
			source: 'hebrew',
			weight: [400, 700],
			axes: { wght: { min: 400, max: 700 } },
			features: TEXT_FEATURES,
		},
	],
	arabic: [
		{
			family: 'Noto Naskh Arabic',
			source: 'persian',
			weight: [400, 700],
			axes: { wght: { min: 400, max: 700 } },
			features: ARABIC_FEATURES,
		},
	],
};

/** Scripts only one language sets: their files are declared on its pages only */
const SCRIPT_LANG: Partial<Record<Script, Lang>> = { arabic: 'fa' };

/** The CJK text face of a language, regular and bold; Shippori Mincho for the kanji of the others */
function cjkFaces(lang: Lang): [Face, Face] {
	if (lang === 'zh' || lang === 'ko') {
		const [family, key] = lang === 'zh' ? ['Noto Serif SC', 'sc'] : ['Noto Serif KR', 'kr'];
		const face = (weight: number): Face => ({
			family,
			source: key as SourceKey,
			weight,
			axes: { wght: weight },
			features: CJK_FEATURES,
		});
		return [face(400), face(700)];
	}
	// Japanese reads in Shippori Mincho 400; kanji in other texts are 500 (DESIGN.md)
	const regular = lang === 'ja' ? 400 : 500;
	return [
		{
			family: 'Shippori Mincho',
			source: `mincho${regular}`,
			weight: regular,
			features: CJK_FEATURES,
		},
		{ family: 'Shippori Mincho', source: 'mincho700', weight: 700, features: CJK_FEATURES },
	];
}

const BRUSH: Face = { family: 'Yuji Syuku', source: 'brush', weight: 400, features: CJK_FEATURES };

/**
 * A character used on at least this share of a language's pages goes into
 * the file all its pages share; the rest of a page's characters into the
 * page's own file
 */
const COMMON_SHARE = 0.3;

/** The id of a page in the manifest, `<lang>/<slug>`; the homepage is `<lang>/` */
const pageId = (lang: Lang, slug = '') => `${lang}/${slug}`;

// ----------------------------------------------------------------- subset

const manifest: FontManifest = { commit: COMMIT, text: {}, faces: [], fallbacks: [], budget: {} };
const written = new Set<string>();

const faceName = (face: Face) =>
	[
		face.family.toLowerCase().replaceAll(' ', '-'),
		typeof face.weight === 'number' ? face.weight : undefined,
		face.style === 'italic' ? 'italic' : undefined,
	]
		.filter(Boolean)
		.join('-');

/**
 * Writes one subset, named by its content, and adds it to the manifest; a
 * subset two languages share (the kanji of most Latin editions) is one file
 */
async function subset(
	face: Face,
	codePoints: Iterable<number>,
	name: string,
	scope: { lang?: Lang; page?: string } = {}
) {
	const { buffer, font } = await source(face.source);
	const covered = [...new Set(codePoints)].filter((cp) => font.hasGlyphForCodePoint(cp));
	if (covered.length === 0) return;
	const text = String.fromCodePoint(...covered.toSorted((a, b) => a - b));
	const options = {
		targetFormat: 'woff2' as const,
		...(face.axes ? { variationAxes: face.axes } : {}),
		...(face.features ? { keepFeatures: face.features } : {}),
	};
	const key = sha256(JSON.stringify([SOURCES[face.source][2], options, text])).slice(0, 10);
	const file = `${name}-${key}.woff2`;
	const known = manifest.faces.find((entry) => entry.file === `/fonts/${file}`);
	if (known) {
		if (scope.lang) known.langs?.push(scope.lang);
		if (scope.page) known.pages?.push(scope.page);
		return;
	}
	const out = path.join(OUT, file);
	if (force || !fs.existsSync(out))
		fs.writeFileSync(out, await subsetFont(buffer, text, options));
	written.add(file);
	manifest.faces.push({
		family: face.family,
		style: face.style ?? 'normal',
		weight: face.weight,
		// A page's own file holds only characters of that page: it needs no range
		...(scope.page ? {} : { unicodeRange: unicodeRange(covered) }),
		file: `/fonts/${file}`,
		bytes: fs.statSync(out).size,
		...(scope.lang ? { langs: [scope.lang] } : {}),
		...(scope.page ? { pages: [scope.page] } : {}),
	});
}

/** A local font sized to the web font's metrics, so the swap moves no line */
async function fallback(
	family: string,
	key: SourceKey,
	local: string[],
	metrics: { unitsPerEm: number; xWidthAvg: number }
): Promise<Fallback> {
	const primary = await fromBuffer((await source(key)).buffer);
	const scale = primary.xWidthAvg / primary.unitsPerEm / (metrics.xWidthAvg / metrics.unitsPerEm);
	const percent = (value: number) =>
		`${((value / primary.unitsPerEm / scale) * 100).toFixed(2)}%`;
	return {
		family: `${family} Fallback`,
		local,
		sizeAdjust: `${(scale * 100).toFixed(2)}%`,
		ascentOverride: percent(primary.ascent),
		descentOverride: percent(Math.abs(primary.descent)),
		lineGapOverride: '0%',
	};
}

// ----------------------------------------------------------------- run

fs.mkdirSync(LICENSES, { recursive: true });

const texts = new Map(LANGS.map((lang) => [lang, languageText(lang)]));
for (const lang of LANGS) manifest.text[lang] = textHash(lang);

// Shared script subsets: the base range plus what any language uses
const used = characters(
	[...texts.values()]
		.flatMap(({ pages, home, languageNames }) => [
			...pages.map(({ text }) => text),
			home,
			languageNames,
		])
		.join('')
).filter((c) => !CJK.test(c));
for (const [script, { base, test }] of Object.entries(SCRIPTS) as [
	Script,
	(typeof SCRIPTS)[Script],
][]) {
	const codePoints = [...expand(base), ...codePointsOf(used.filter((c) => test.test(c)))].filter(
		(cp) => script === 'core' || script === 'basic' || (!inCore(cp) && !inBasic(cp))
	);
	const lang = SCRIPT_LANG[script];
	for (const face of SCRIPT_FACES[script])
		await subset(face, codePoints, `${faceName(face)}-${script}`, lang ? { lang } : {});
}

/** A page as the fonts see it: what it sets in regular, in bold, in the brush face */
interface Unit {
	id: string;
	/** Everything it sets (the shared Latin files) */
	text: string;
	italic: string;
	regular: Set<string>;
	bold: Set<string>;
	brush: Set<string>;
}

const isCjk = (c: string) => CJK.test(c);
const cjkSet = (...parts: string[]) => new Set([...parts.join('')].filter(isCjk));
const plates = new Set(PLATE_TEXT);

/** The pages of a language, the homepage first */
function units(lang: Lang): Unit[] {
	const { pages, ui, home, homeBold, homeItalic, languageNames } = texts.get(lang)!;
	return [
		{
			id: pageId(lang),
			text: home,
			italic: homeItalic,
			regular: cjkSet(home, languageNames),
			bold: cjkSet(homeBold),
			brush: plates,
		},
		...pages.map(({ slug, text, bold, italic, glosses, plate }) => ({
			id: pageId(lang, slug),
			text: `${ui}\n${text}`,
			italic,
			regular: cjkSet(ui, languageNames, text),
			bold: cjkSet(ui, bold),
			brush: new Set([...plates, ...plate, ...glosses]),
		})),
	];
}

/** Characters on at least COMMON_SHARE of the pages */
function common(sets: Set<string>[]): Set<string> {
	const count = new Map<string, number>();
	for (const set of sets) for (const c of set) count.set(c, (count.get(c) ?? 0) + 1);
	return new Set([...count].filter(([, n]) => n >= sets.length * COMMON_SHARE).map(([c]) => c));
}

/** One file for the characters many pages share, one per page for the rest */
async function perPage(face: Face, lang: Lang, sets: { id: string; chars: Set<string> }[]) {
	const shared = common(sets.map(({ chars }) => chars));
	await subset(face, codePointsOf(shared), `${faceName(face)}-common`, { lang });
	for (const { id, chars } of sets) {
		const own = [...chars].filter((c) => !shared.has(c));
		await subset(face, codePointsOf(own), `${faceName(face)}-page`, { page: id });
	}
}

for (const lang of LANGS) {
	const pages = units(lang);
	const [regular, heavy] = cjkFaces(lang);
	await perPage(
		regular,
		lang,
		pages.map((unit) => ({ id: unit.id, chars: unit.regular }))
	);
	await perPage(
		heavy,
		lang,
		pages.map((unit) => ({ id: unit.id, chars: unit.bold }))
	);
	// Chinese and Korean set their characters in their own face; Shippori
	// Mincho only sets what is marked lang="ja" there: the plates' kanji
	if (lang === 'zh' || lang === 'ko') {
		for (const face of cjkFaces('de')) {
			await subset(face, codePointsOf(plates), `${faceName(face)}-plates`, { lang });
		}
	}
	await subset(BRUSH, codePointsOf(plates), `${faceName(BRUSH)}-plates`, { lang });
	for (const { id, brush } of pages) {
		const own = [...brush].filter((c) => !plates.has(c));
		await subset(BRUSH, codePointsOf(own), `${faceName(BRUSH)}-page`, { page: id });
	}
}

const { georgia, courierNew } = entireMetricsCollection;
manifest.fallbacks = [
	await fallback('Source Serif 4', 'serif', ['Georgia', 'Times New Roman'], georgia),
	await fallback('IBM Plex Mono', 'mono', ['Courier New', 'Courier'], courierNew),
];

for (const [dir, expected] of Object.entries(LICENSE_FILES)) {
	fs.writeFileSync(path.join(LICENSES, `${dir}-OFL.txt`), await load(dir, 'OFL.txt', expected));
}

/**
 * What a first page loads: the shared files its characters fall into, bold
 * ones only for what it sets in bold, and its own files. Not the medium mono
 * (only the skip link sets it) and no italic where the script has none
 * (Hebrew, Persian, CJK: global.css)
 */
const UPRIGHT: readonly Lang[] = ['he', 'fa', 'ja', 'zh', 'ko'];
const BOLD_FAMILIES = new Set(['Shippori Mincho', 'Noto Serif SC', 'Noto Serif KR']);

function firstLoad(lang: Lang, unit: Unit): number {
	const regular = codePointsOf(new Set(unit.text));
	const italic = codePointsOf(new Set(unit.italic));
	const bold = codePointsOf(unit.bold);
	const brush = codePointsOf(plates);
	const loads = (file: FontFile) => {
		if (file.pages) return file.pages.includes(unit.id);
		if (file.langs && !file.langs.includes(lang)) return false;
		if (file.family === 'IBM Plex Mono' && file.weight === 500) return false;
		if (file.style === 'italic' && UPRIGHT.includes(lang)) return false;
		const chars =
			file.family === BRUSH.family
				? brush
				: BOLD_FAMILIES.has(file.family) && file.weight === 700
					? bold
					: file.family === 'Source Serif 4' && file.style === 'italic'
						? italic
						: regular;
		const ranges = parseRange(file.unicodeRange!);
		return chars.some((cp) => ranges.some(([from, to]) => cp >= from && cp <= to));
	};
	return manifest.faces.filter(loads).reduce((sum, file) => sum + file.bytes, 0);
}

for (const lang of LANGS) {
	const [homepage, ...rest] = units(lang);
	const articles = rest.map((unit) => firstLoad(lang, unit)).toSorted((a, b) => a - b);
	manifest.budget[lang] = {
		home: firstLoad(lang, homepage!),
		median: articles[Math.floor(articles.length / 2)]!,
		max: articles.at(-1)!,
	};
}

for (const name of fs.readdirSync(OUT)) {
	if (name.endsWith('.woff2') && !written.has(name)) fs.unlinkSync(path.join(OUT, name));
}
manifest.faces.sort((a, b) => a.file.localeCompare(b.file));
fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, '\t')}\n`);

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`.padStart(9);
const total = manifest.faces.reduce((sum, file) => sum + file.bytes, 0);
console.log(`${manifest.faces.length} font files, ${kb(total).trim()} in all. First page:`);
console.log('        homepage  article (median)  article (max)');
for (const lang of LANGS) {
	const { home, median, max } = manifest.budget[lang]!;
	console.log(`  ${lang}  ${kb(home)}  ${kb(median)}         ${kb(max)}`);
}
