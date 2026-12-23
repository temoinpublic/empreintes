// Le journal tel qu'il est range dans le depot : un releve plein y est entier
// (`<id>.json`) ou en parts (`<id>-0001.json`, ...), recollees a l'octet pres.

import fs from 'node:fs';
import path from 'node:path';
import { partsDuReleve } from './journal.mjs';

/**
 * Le dossier du journal, lu une fois : `noms` donne chaque fichier sous son nom
 * PUBLIC, un releve en parts sous son seul `<id>.json` ; `lire(nom)` rend ses
 * octets, `taille(nom)` leur nombre et `parts(nom)` le nombre de fichiers.
 */
export function dossierDuJournal(dossier) {
	const presents = fs.readdirSync(dossier);
	const releves = partsDuReleve(presents);
	const parts = new Set([...releves.values()].flat());
	const noms = [...new Set([...presents.filter((f) => !parts.has(f)), ...releves.keys()])].sort();
	const chemins = (nom) => (releves.get(nom) ?? [nom]).map((f) => path.join(dossier, f));
	const lire = (nom) => Buffer.concat(chemins(nom).map((f) => fs.readFileSync(f)));
	const taille = (nom) => chemins(nom).reduce((somme, f) => somme + fs.statSync(f).size, 0);
	return { noms, lire, lireJson: (nom) => JSON.parse(lire(nom).toString('utf8')), taille, parts: (nom) => chemins(nom).length };
}
