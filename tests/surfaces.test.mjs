import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const BORD_LATERAL = /border-(?:left|right|inline-(?:start|end))(?:-width)?:\s*([\d.]+)(px|r?em)/g;
/** Une couleur d'ecriture claire (le texte du theme sombre) n'est pas un fond. */
const ECRITURE = /(?:texte|doux|(?<![\w-])color):\s*$/;

function estCreme(hexa) {
	const long = hexa.length === 4 ? hexa.replace(/[\da-f]/gi, '$&$&') : hexa;
	const [r, v, b] = [1, 3, 5].map((i) => parseInt(long.slice(i, i + 2), 16));
	return b >= 200 && r >= v && v >= b && r - b >= 3;
}

/** Les fonds creme, les bordures laterales et le verre depoli d'une source. */
function signesDe(source) {
	const cremes = [...source.matchAll(/#(?:[\da-f]{6}|[\da-f]{3})\b/gi)].filter((m) => estCreme(m[0]) && !ECRITURE.test(source.slice(0, m.index)));
	const bords = [...source.matchAll(BORD_LATERAL)].filter(([, largeur, unite]) => Number(largeur) * (unite === 'px' ? 1 : 16) >= 2);
	const autres = source.matchAll(/inset\s+-?[2-9]px\s+0|backdrop-filter\s*:/g);
	return [...cremes, ...bords, ...autres].map((m) => m[0]);
}

test('signesDe : le creme, la bordure laterale et le verre depoli, jamais un gris ni un filet', () => {
	assert.deepEqual(signesDe('--fond: #faf8f4; border-left: 5px solid red; backdrop-filter: blur(10px);'), ['#faf8f4', 'border-left: 5px', 'backdrop-filter:']);
	assert.deepEqual(signesDe('--texte: #f1ebe0; --trait: #e4e4e4; border-left: 1px solid;'), []);
});

test('les pages restent blanches ou grises, sans bordure laterale ni verre depoli', () => {
	for (const f of ['../public/style.css', '../public/icone.svg', '../src/pages.mjs', '../src/verify.mjs'])
		assert.deepEqual(signesDe(readFileSync(new URL(f, import.meta.url), 'utf8')), [], f);
});
