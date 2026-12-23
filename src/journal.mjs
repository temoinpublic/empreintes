// Ce que la surface tire des fichiers du journal : la liste des tours,
// l'index des empreintes et le verdict de fraicheur. Pur : ni disque, ni reseau.

import { CLES_SLH_DU_JOURNAL, toursSansSignatureSlh } from './slh.mjs';

/** Un identifiant de tour, tel que l'entrepot le nomme. */
export const ID_DE_TOUR = /^\d{8}T\d{6}Z$/;

/** Les fichiers du journal qui se publient ; tout le reste (cache, .bak) reste chez l'entrepot. */
export const FICHIER_PUBLIE = /^(\d{8}T\d{6}Z\.(json|delta\.json|racine|racine\.ots|racine\.tsr|racine\.jws|racine\.slh)|cle-slh-dsa(-\d+)?\.pub|ancrages\.json|sources-temoin\.json|sources-nommees\.json|depots\.jsonl)$/;

/** Le fichier des depots, a l'adresse publique que les recus et la documentation nomment. */
export const DEPOTS = 'depots.jsonl';
const PART_DES_DEPOTS = /^depots-(\d{4})\.jsonl$/;

/**
 * Les parts de `depots.jsonl`, dans l'ordre. L'entrepot le pousse coupe
 * (`depots-0001.jsonl`, ...) parce que GitHub refuse un fichier de plus de
 * 100 Mio ; la construction les recolle, octet pour octet. Une part qui manque
 * leve : le fichier recolle ne hacherait plus vers la feuille `depots:<n>`.
 */
export function partsDesDepots(noms) {
	const parts = noms.filter((n) => PART_DES_DEPOTS.test(n)).sort();
	parts.forEach((nom, i) => {
		const attendu = `depots-${String(i + 1).padStart(4, '0')}.jsonl`;
		if (nom !== attendu) throw new Error(`part des depots manquante : ${attendu}`);
	});
	return parts;
}

const PART_DU_RELEVE = /^(\d{8}T\d{6}Z)-(\d{4})\.json$/;

/**
 * Les releves pleins ranges en parts : `<id>.json` vers ses `<id>-0001.json`, ...
 * dans l'ordre (D-158, le releve grossit vers la limite de GitHub). Une part qui
 * manque leve, comme un releve present a la fois entier et en parts.
 */
export function partsDuReleve(noms) {
	const releves = new Map();
	for (const nom of [...noms].sort()) {
		const m = PART_DU_RELEVE.exec(nom);
		if (!m) continue;
		const entier = `${m[1]}.json`;
		const parts = releves.get(entier) ?? [];
		const attendu = `${m[1]}-${String(parts.length + 1).padStart(4, '0')}.json`;
		if (nom !== attendu) throw new Error(`part du releve manquante : ${attendu}`);
		releves.set(entier, [...parts, nom]);
	}
	for (const entier of releves.keys()) if (noms.includes(entier)) throw new Error(`${entier} : entier et en parts`);
	return releves;
}

/** Une preuve d'objet publiee par l'entrepot : `preuves/<sha256>.json`. */
export const PREUVE_PUBLIEE = /^[0-9a-f]{64}\.json$/;

/** Les feuilles qui sont des objets de l'archive, sans les manifestes ni les listes du tour. */
export const estUnObjet = (f) => !/^(manifeste|liste):/.test(f.cle);

/** L'instant d'un tour, en ISO, depuis son identifiant. */
export function instantDe(id) {
	const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(id);
	if (!m) throw new Error(`identifiant de tour illisible : ${id}`);
	return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

/**
 * Le resume d'un tour : ce que la page et le verificateur lisent sans ouvrir le
 * releve ; `octets`, la taille du fichier publie ; `base`, le releve plein dont
 * un tour publie en delta se reconstruit (D-158), null pour un releve plein ;
 * `parts`, seulement quand le depot range le releve en plusieurs fichiers.
 */
export function resumeDe(releve, ancrage, fichiers, octets = null, base = null, parts = 1) {
	return {
		id: releve.id,
		instant: instantDe(releve.id),
		feuilles: releve.feuilles.length,
		octets,
		...(parts > 1 ? { parts } : {}),
		base,
		objets: releve.feuilles.filter(estUnObjet).length,
		precedente: releve.precedente,
		arbre: releve.arbre,
		racine: releve.racine,
		ots: ancrage?.ots ?? null,
		bloc: ancrage?.bloc ?? null,
		horodatage: ancrage?.horodatage?.etat ?? null,
		depots: Number(/^depots:(\d+)$/.exec(releve.feuilles.find((f) => f.cle.startsWith('depots:'))?.cle ?? '')?.[1] ?? 0),
		fichiers: fichiers.filter((f) => f.startsWith(`${releve.id}.`)).sort()
	};
}

/**
 * L'index des empreintes, nourri tour par tour dans l'ordre : pour chaque
 * sha256, chaque cle qui l'a porte, son jour et le premier et le dernier tour
 * qui l'ont vu. `ajouter` ne garde rien du releve : la construction lit les
 * tours l'un apres l'autre et laisse partir chacun, au lieu de tous les tenir.
 */
export function creerLIndex() {
	const parSha = new Map();
	return {
		ajouter(releve) {
			for (const f of releve.feuilles) {
				if (!estUnObjet(f)) continue;
				const parCle = parSha.get(f.sha256) ?? new Map();
				const vu = parCle.get(f.cle) ?? { cle: f.cle, jour: f.jour, premier: releve.id };
				vu.dernier = releve.id;
				parCle.set(f.cle, vu);
				parSha.set(f.sha256, parCle);
			}
		},
		/** Partage par les deux premiers caracteres hexadecimaux. */
		parts() {
			const parts = {};
			for (const [sha, parCle] of [...parSha].sort(([a], [b]) => (a < b ? -1 : 1))) {
				(parts[sha.slice(0, 2)] ??= {})[sha] = [...parCle.values()];
			}
			return parts;
		}
	};
}

/** L'index de releves deja lus, dans l'ordre des tours. */
export function indexDesEmpreintes(releves) {
	const index = creerLIndex();
	for (const releve of releves) index.ajouter(releve);
	return index.parts();
}

const HEURE = 3600 * 1000;
/** Au-dela, le dernier tour est vieux : l'entrepot tourne plusieurs fois par jour. */
export const SEUIL_ATTENTION_H = 12;
export const SEUIL_ROUGE_H = 36;
/** Une preuve encore aux calendriers apres ce delai n'atteindra plus Bitcoin seule. */
export const SEUIL_CALENDRIER_H = 48;
/** Un horodatage qualifie par jour : au-dela, le dernier en manque au moins un. */
export const SEUIL_HORODATAGE_H = 36;
/** GitHub refuse un fichier au-dela de 100 Mio : un releve qui l'atteint arrete la copie du journal. */
export const LIMITE_FICHIER_GITHUB = 100 * 1024 * 1024;
/** Le releve porte l'etat entier et grossit avec lui (D-158) : attention a la moitie de la limite, rouge aux neuf dixiemes. */
export const SEUIL_RELEVE_ATTENTION = LIMITE_FICHIER_GITHUB / 2;
export const SEUIL_RELEVE_ROUGE = (LIMITE_FICHIER_GITHUB * 9) / 10;

const enMio = (octets) => (octets / (1024 * 1024)).toFixed(1).replace('.', ',');

/** Le constat sur la taille d'un releve, et son niveau ; null sous le seuil, sans taille connue, ou range en parts. */
export function constatDeTaille(tour) {
	if (tour?.parts > 1 || !(tour?.octets > SEUIL_RELEVE_ATTENTION)) return null;
	const niveau = tour.octets > SEUIL_RELEVE_ROUGE ? 'rouge' : 'attention';
	return { niveau, constat: `releve ${tour.id} : ${enMio(tour.octets)} Mio, la limite d'un fichier GitHub est ${enMio(LIMITE_FICHIER_GITHUB)} Mio` };
}

/**
 * Un tour dont l'ancrage a echoue (`erreur`) ou manque est prouve par le
 * premier tour ancre dans Bitcoin qui le suit : chaque releve porte la racine du
 * precedent (`precedente`), donc l'ancre du suivant date aussi celui-ci. Sans
 * cela, un seul echec des calendriers laissait la sonde en `attention` pour
 * toujours. Un tour encore `calendrier` ne l'est pas : sa preuve doit monter.
 */
const couvertParLaChaine = (tour, dernierAncre) => (tour.ots === 'erreur' || tour.ots == null) && tour.id < dernierAncre;

/**
 * La base des depots se tait (`attente` illisible) : les depots ne s'ecrivent
 * plus, la sonde le dit au lieu d'un `null` muet.
 */
export function avecLaBase(v, baseLue) {
	if (baseLue) return v;
	return { alerte: v.alerte === 'rouge' ? 'rouge' : 'attention', constats: [...v.constats, 'base des depots illisible'] };
}

/**
 * Le verdict de la sonde : `ok`, `attention` ou `rouge`, avec ses constats.
 * Une copie SUSPENDUE de propos delibere ne lit plus l'age ni les ancrages, qui
 * ne bougent plus par construction : un seul constat, `attention`, qui la nomme.
 */
export function verdict(tours, maintenant = new Date(), copie = null, clesSlh = CLES_SLH_DU_JOURNAL) {
	if (tours.length === 0) return { alerte: 'rouge', constats: ['aucun tour publie'] };
	if (copie?.etat === 'suspendue') {
		return { alerte: 'attention', constats: [`copie du journal suspendue depuis le ${copie.depuis} : dernier tour publie ${tours.at(-1).id}`] };
	}
	const constats = [];
	let alerte = 'ok';
	const monter = (niveau) => {
		if (niveau === 'rouge' || alerte === 'ok') alerte = niveau;
	};
	const dernier = tours.at(-1);
	const age = (maintenant - new Date(dernier.instant)) / HEURE;
	if (age > SEUIL_ROUGE_H) monter('rouge');
	else if (age > SEUIL_ATTENTION_H) monter('attention');
	if (age > SEUIL_ATTENTION_H) constats.push(`dernier tour ${dernier.id}, il y a ${Math.round(age)} h`);
	const dernierAncre = tours.findLast((t) => t.ots === 'bitcoin')?.id ?? '';
	for (const t of tours) {
		const enAttente = t.ots !== 'bitcoin' && !couvertParLaChaine(t, dernierAncre) && (maintenant - new Date(t.instant)) / HEURE > SEUIL_CALENDRIER_H;
		if (enAttente) {
			monter('attention');
			constats.push(`${t.id} : preuve ${t.ots ?? 'absente'} depuis plus de ${SEUIL_CALENDRIER_H} h`);
		}
	}
	const horodate = tours.findLast((t) => t.fichiers?.includes(`${t.id}.racine.tsr`));
	// Aucun horodatage du tout se mesure depuis le premier tour : un age nul taisait l'absence entiere.
	const ageHorodatage = (maintenant - new Date((horodate ?? tours[0]).instant)) / HEURE;
	if (ageHorodatage > SEUIL_HORODATAGE_H) {
		monter('attention');
		constats.push(horodate ? `dernier horodatage qualifie ${horodate.id}, il y a ${Math.round(ageHorodatage)} h` : `aucun horodatage qualifie publie en ${Math.round(ageHorodatage)} h`);
	}
	// La limite se mesure sur le dernier releve PLEIN : un delta est petit par construction.
	const taille = constatDeTaille(tours.findLast((t) => !t.base) ?? dernier);
	if (taille) {
		monter(taille.niveau);
		constats.push(taille.constat);
	}
	const sansSlh = toursSansSignatureSlh(tours, clesSlh);
	if (sansSlh.length) {
		monter('attention');
		constats.push(`${sansSlh.length} tour(s) sans signature post-quantique, dernier ${sansSlh.at(-1).id}`);
	}
	return { alerte, constats };
}

/**
 * Les passages d'une empreinte dans les releves du journal, lus dans l'index publie : `lire(chemin)` rend une Response.
 * Une liste vide dit l'absence ; null, que l'index n'a pas repondu.
 */
export async function archivesDeLEmpreinte(empreinte, lire) {
	try {
		const r = await lire(`/index/${empreinte.slice(0, 2)}.json`);
		if (r.status === 404) return [];
		return r.ok ? ((await r.json())[empreinte] ?? []) : null;
	} catch {
		return null;
	}
}
