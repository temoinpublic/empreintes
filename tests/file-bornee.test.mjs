import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileBornee } from '../src/file-bornee.mjs';

const tour = () => new Promise((r) => setTimeout(r, 1));

test('au plus N travaux a la fois, dans l ordre d arrivee, chacun rend son resultat', async () => {
	let attentes = 0;
	const file = fileBornee(2, () => attentes++);
	let enCours = 0;
	let sommet = 0;
	const commences = [];
	const rendus = await Promise.all(
		[0, 1, 2, 3, 4].map((n) =>
			file(async () => {
				commences.push(n);
				sommet = Math.max(sommet, ++enCours);
				await tour();
				enCours--;
				return n * 10;
			})
		)
	);
	assert.deepEqual(rendus, [0, 10, 20, 30, 40]);
	assert.deepEqual(commences, [0, 1, 2, 3, 4]);
	assert.equal(sommet, 2);
	assert.equal(attentes, 3);
});

test('un travail en echec rend sa place', async () => {
	const file = fileBornee(1);
	await assert.rejects(file(() => Promise.reject(new Error('panne'))), /panne/);
	assert.equal(await file(() => 'suivant'), 'suivant');
});

// Le 2026-12-24, trente depots a la fois sur des sites lents prenaient toutes les connexions du service : 503 pour tous.
test('chaque appel de la glane au service passe par sa file, bornee aux huit connexions de sa voie', () => {
	const glane = fs.readFileSync(new URL('../scripts/glaner-actes.mjs', import.meta.url), 'utf8');
	const appels = [...glane.matchAll(/poster\('/g)].length;
	assert.ok(appels >= 3);
	assert.equal([...glane.matchAll(/auService\([^\n]*poster\('/g)].length, appels);
	assert.ok(Number(/const APPELS_AU_SERVICE = (\d+);/.exec(glane)[1]) <= 8);
});
