// Les disparus et l'historique des registres vivent sur changedon (D-434) : temoinpublic n'y garde que la preuve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decider } from '../src/hote.mjs';

const CAS = [
	['/disparus', 'https://changedon.com/fr/retraits/'],
	['/disparus.xml', 'https://changedon.com/fr/retraits/'],
	['/disparus/exemple-fr', 'https://changedon.com/fr/retraits/'],
	['/historique-des-registres', 'https://changedon.com/fr/alertes/']
];

test('les disparus et l historique des registres renvoient en 301 vers une page francaise de changedon, depuis chaque edition', () => {
	for (const hote of ['temoinpublic.fr', 'datumszeuge.de', 'www.datumszeuge.de'])
		for (const [chemin, vers] of CAS) assert.deepEqual(decider(`https://${hote}${chemin}`), { action: 'redirection', vers }, `${hote}${chemin}`);
});

test('les voisins ne bougent pas', () => {
	assert.deepEqual(decider('https://temoinpublic.fr/disparus-x'), { action: 'suivant' });
	assert.deepEqual(decider('https://temoinpublic.fr/marches-publics'), { action: 'suivant' });
});
