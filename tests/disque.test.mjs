import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dossierDuJournal } from '../src/disque.mjs';
import { constatDeTaille, resumeDe, SEUIL_RELEVE_ROUGE } from '../src/journal.mjs';

const ID = '20270301T041200Z';
const RELEVE = { id: ID, precedente: 'p', arbre: 'a', racine: 'r', feuilles: [{ cle: 'src/été', sha256: 'aa11', jour: '2027-03-01' }] };

function dossier(t, fichiers) {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
	t.after(() => fs.rmSync(d, { recursive: true }));
	for (const [nom, contenu] of Object.entries(fichiers)) fs.writeFileSync(path.join(d, nom), contenu);
	return d;
}

test('un releve en parts se lit sous son nom entier, a l octet pres, meme coupe dans un caractere', (t) => {
	const octets = Buffer.from(JSON.stringify(RELEVE));
	const coupe = octets.indexOf(Buffer.from('é')) + 1;
	const journal = dossierDuJournal(dossier(t, { [`${ID}-0001.json`]: octets.subarray(0, coupe), [`${ID}-0002.json`]: octets.subarray(coupe), [`${ID}.racine`]: 'r\n' }));
	assert.deepEqual(journal.noms, [`${ID}.json`, `${ID}.racine`]);
	assert.ok(journal.lire(`${ID}.json`).equals(octets));
	assert.deepEqual(journal.lireJson(`${ID}.json`), RELEVE);
	assert.equal(journal.taille(`${ID}.json`), octets.length);
	assert.equal(journal.parts(`${ID}.json`), 2);
	assert.equal(journal.parts(`${ID}.racine`), 1);
});

test('la sonde ne juge plus la limite d un fichier sur un releve range en parts', () => {
	const gros = SEUIL_RELEVE_ROUGE + 1;
	assert.equal(constatDeTaille(resumeDe(RELEVE, undefined, [], gros)).niveau, 'rouge');
	const enParts = resumeDe(RELEVE, undefined, [], gros, null, 3);
	assert.equal(enParts.parts, 3);
	assert.equal(constatDeTaille(enParts), null);
	assert.ok(!('parts' in resumeDe(RELEVE, undefined, [], gros)));
});
