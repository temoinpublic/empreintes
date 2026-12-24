// La glane des actes des communes (D-178), un passage : pour chaque commune des
// departements demandes, lit poliment son site officiel (robots.txt respecte,
// un appel par hote toutes les 5 s, agent nomme, un refus laisse le site pour
// le jour), trouve ses PDF d'actes et les fait dater par le temoin, sous le
// jeton de la flotte. Ne depose qu'un PDF qu'il n'a jamais depose.
//
//   JETON_FLOTTE=... node scripts/glaner-actes.mjs --departements 17,37 --etat <dossier>
//     [--base https://temoinpublic.fr] [--paralleles 6] [--par-commune 40] [--communes-max N] [--communes 17245,37031] [--sec]
//     [--relectures 5000] [--relecture-jours 7] [--relecteurs 6]
//
// L'etat (`glane.json` : robots.txt lus, PDF deja deposes) et le releve du jour
// (`glane-<jour>.tsv`, une ligne par commune) vivent dans `--etat`, hors du depot.
// Apres une commune dont chaque page s'est lue, la glane dit au service quels
// actes deja dates y sont encore lies et lesquels ont disparu (D-205).
// Elle releve aussi, sans les deposer, les documents budgetaires (D-185) des pages
// d'actes et des pages « budget / finances » : genre, exercice, budget, couche
// texte, page de garde (SIRET, exercice, libelle du budget), dans `glane-<jour>-budgets.jsonl` ;
// chaque document n'est lu qu'une fois.
// Avant les communes, elle redemande la datation des actes deja dates les plus
// anciennement lus (D-193, `--relectures` par passage, `--par-commune` au plus par commune, tous les
// `--relecture-jours`, `--relecteurs` a la fois) :
// le temoin du service relit la source, note les memes octets ou une adresse en
// 404/410, et date une version nouvelle ; releve dans `glane-<jour>-relectures.jsonl`.
// Chaque lecture et chaque commune ont leur echeance propre (`src/echeance.mjs`) ; un
// passage relance le meme jour reprend apres les communes deja au releve. Chaque
// ouvrier dit l'etape qu'il attend, et un ouvrier immobile cinq minutes est nomme au
// journal avec son adresse (`src/sentinelle.mjs`, ligne `immobiles`).

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';
import { renouvelerLesConnexions } from '../src/connexions.mjs';
import { DEPARTEMENTS } from '../src/departements.mjs';
import { EcheanceDepassee, sousEcheance, tantQue } from '../src/echeance.mjs';
import { ecrireLEtat, lireLEtat } from '../src/etat-glane.mjs';
import { armerLaGardeDArret } from '../src/garde-arret.mjs';
import { fileBornee } from '../src/file-bornee.mjs';
import { Sentinelle, veiller } from '../src/sentinelle.mjs';
import { AGENT_GLANE, Disjoncteur, aRelire, relireSansPasserSonTour, acteDuLien, communesDuReleve, coucheTexte, communesServies, documentBudgetaireDe, enLargeurDAbord, identiteDuPdf, estUnePasserelle, issueDeRelecture, liensDe, lotsDuPassage, pagesBudget, pagesCandidates, pdfsDe, refusDeDepot, reglesRobots, robotsPermet, statutLu, telechargementsDe } from '../src/glane.mjs';

const { values: options } = parseArgs({
	options: {
		departements: { type: 'string' },
		etat: { type: 'string' },
		base: { type: 'string', default: 'https://temoinpublic.fr' },
		paralleles: { type: 'string', default: '6' },
		'par-commune': { type: 'string', default: '40' },
		'communes-max': { type: 'string', default: '0' },
		communes: { type: 'string' },
		// 5 000 par passage : les 150 000 actes dates du 2026-11-15 relus en 30 jours.
		relectures: { type: 'string', default: '5000' },
		// Caddy n'ouvre que 8 connexions vers le service (vps5) : a 30, il repondait 503 en deux minutes.
		relecteurs: { type: 'string', default: '6' },
		'relecture-jours': { type: 'string', default: '7' },
		sec: { type: 'boolean', default: false }
	}
});
if (!options.departements || !options.etat) {
	console.error('usage : --departements 17,37 --etat <dossier> [--sec]');
	process.exit(2);
}
const JETON = process.env.JETON_FLOTTE;
if (!JETON && !options.sec) {
	console.error('JETON_FLOTTE absent : --sec pour une lecture sans depot');
	process.exit(2);
}

const INTERVALLE_MS = 5000;
const DELAI_MS = 20000;
const DOC_DELAI_MS = 60000;
// Les relecteurs attendent la fin des pauses du disjoncteur pendant ce temps au plus, puis laissent la file au passage suivant.
const RELECTURES_ATTENTE_MS = 2 * 3600000;
const POST_DELAI_MS = 90000;
// L'echeance propre d'une lecture tombe MARGE_MS apres celle du fetch ; une commune entiere a COMMUNE_MS.
const MARGE_MS = 10000;
const COMMUNE_MS = 30 * 60000;
// Le tour fini, le processus a ARRET_MS pour s'arreter de lui-meme avant d'etre tue.
const ARRET_MS = 30000;
const COMMUNES_PAR_REPARTITEUR = 500;
const IMMOBILE_MS = 5 * 60000;
const VEILLE_MS = 60000;
const OCTETS_MAX = 3e6;
const ROBOTS_DUREE_MS = 7 * 24 * 3600 * 1000;
const REFUS = new Set([403, 418, 429, 503]);
const ESSAIS_MAX = 3;
const DOC_OCTETS_MAX = 15e6;
const BUDGETS_PAR_COMMUNE = 15;
const LECTURES_DE_DOCUMENTS = 4;
// Les connexions que Caddy ouvre pour la flotte (vps5, empreintes.caddy).
const APPELS_AU_SERVICE = 8;
const jour = new Date().toISOString().slice(0, 10);
fs.mkdirSync(options.etat, { recursive: true });
const fichierEtat = path.join(options.etat, 'glane.json');
const lignesDe = (fichier) => readline.createInterface({ input: fs.createReadStream(fichier), crlfDelay: Infinity });
// Lu et ecrit une entree par ligne : jamais une chaine de la taille de l'etat (src/etat-glane.mjs).
const etat = fs.existsSync(fichierEtat) ? await lireLEtat(lignesDe(fichierEtat)) : {};
etat.robots ??= {};
etat.pdfs ??= {};
etat.budgets ??= {};
const sauver = () => ecrireLEtat(fs, fichierEtat, etat);

// L'ouvrier courant (un numero, ou `r<n>` pour un relecteur) suit chaque await de sa commune.
const ouvrierCourant = new AsyncLocalStorage();
const sentinelle = new Sentinelle();
const arreterLaVeille = veiller(sentinelle, { toutesLesMs: VEILLE_MS, seuilMs: IMMOBILE_MS, dire: (immobiles) => console.error(JSON.stringify({ immobiles })) });
const noter = (quoi, ou) => {
	const qui = ouvrierCourant.getStore();
	if (qui !== undefined) sentinelle.noter(qui, quoi, ou);
};

// Un appel par hote toutes les INTERVALLE_MS, file par hote ; un hote qui refuse est laisse pour le passage.
const prochain = new Map();
const refuses = new Set();
async function tourDe(hote) {
	noter('tour', hote);
	const t = Math.max(Date.now(), prochain.get(hote) ?? 0);
	prochain.set(hote, t + INTERVALLE_MS);
	await new Promise((r) => setTimeout(r, Math.max(0, t - Date.now())));
}

/**
 * Une lecture reseau sous l'echeance de sa propre horloge, `MARGE_MS` apres le
 * delai du `fetch` : `{ statut: 'echeance' }` quand le `fetch` n'a pas tenu le sien.
 */
async function sousSonEcheance(ms, url, lecture) {
	noter('lecture', url);
	try {
		return await sousEcheance(ms + MARGE_MS, url, (arret) => lecture(AbortSignal.any([AbortSignal.timeout(ms), arret])));
	} catch (e) {
		if (e instanceof EcheanceDepassee) return { statut: 'echeance' };
		throw e;
	}
}

async function lireTexte(url) {
	const hote = new URL(url).hostname;
	if (refuses.has(hote)) return { statut: 'refuse' };
	await tourDe(hote);
	return sousSonEcheance(DELAI_MS, url, (signal) => recevoirTexte(url, hote, signal));
}

async function recevoirTexte(url, hote, signal) {
	let r;
	try {
		r = await fetch(url, { headers: { 'user-agent': AGENT_GLANE, accept: 'text/html,text/plain;q=0.9' }, redirect: 'follow', signal });
	} catch (e) {
		return { statut: String(e.cause?.code ?? e.name ?? 'reseau') };
	}
	if (REFUS.has(r.status)) refuses.add(hote);
	if (!r.ok) {
		await r.body?.cancel();
		return { statut: r.status };
	}
	const morceaux = [];
	let taille = 0;
	let tronque = false;
	for await (const m of r.body) {
		taille += m.byteLength;
		if (taille > OCTETS_MAX) {
			tronque = true;
			break;
		}
		morceaux.push(m);
	}
	return { statut: r.status, tronque, url: r.url, texte: Buffer.concat(morceaux).toString('utf8') };
}

const robotsEnVol = new Map();
async function permis(url) {
	const hote = new URL(url).hostname;
	const connu = etat.robots[hote];
	if (!(connu && Date.now() - Date.parse(connu.lu) < ROBOTS_DUREE_MS)) {
		// Seules les regles restent en memoire, jamais le texte lu : une page HTML servie pour robots.txt pese des centaines de Ko.
		if (!robotsEnVol.has(hote)) robotsEnVol.set(hote, lireTexte(`${new URL(url).origin}/robots.txt`).then((r) => ({ statut: r.statut, regles: r.texte ? reglesRobots(r.texte) : [] })));
		noter('robots', hote);
		const r = await robotsEnVol.get(hote);
		// RFC 9309 : injoignable ou en erreur serveur, rien ce jour-la ; absent, tout est permis.
		if (typeof r.statut !== 'number' || r.statut >= 500 || REFUS.has(r.statut)) return false;
		etat.robots[hote] = { lu: new Date().toISOString(), regles: r.regles };
	}
	return robotsPermet(etat.robots[hote].regles, url);
}

async function page(url, lus = []) {
	if (!(await permis(url))) {
		lus.push('robots');
		return { statut: 'robots', liens: [] };
	}
	const r = await lireTexte(url);
	lus.push(statutLu(r));
	return { statut: r.statut, liens: r.texte ? liensDe(r.texte, r.url) : [] };
}

// Un document budgetaire se lit une fois, borne en octets, quatre a la fois au plus pour toute la glane.
const aSonTour = fileBornee(LECTURES_DE_DOCUMENTS, () => noter('file des documents'));
// Au-dela, un depot lent (30 s sur le site d'une mairie) attend chez Caddy au lieu d'attendre ici.
const auService = fileBornee(APPELS_AU_SERVICE, () => noter('file du service'));

async function lireDocument(url) {
	const hote = new URL(url).hostname;
	if (refuses.has(hote)) return { statut: 'refuse' };
	await tourDe(hote);
	return sousSonEcheance(DOC_DELAI_MS, url, (signal) => recevoirDocument(url, hote, signal));
}

async function recevoirDocument(url, hote, signal) {
	let r;
	try {
		r = await fetch(url, { headers: { 'user-agent': AGENT_GLANE, accept: 'application/pdf,*/*;q=0.8' }, redirect: 'follow', signal });
	} catch (e) {
		return { statut: String(e.cause?.code ?? e.name ?? 'reseau') };
	}
	if (REFUS.has(r.status)) refuses.add(hote);
	if (!r.ok) {
		await r.body?.cancel();
		return { statut: r.status };
	}
	const morceaux = [];
	let taille = 0;
	let tronque = false;
	try {
		for await (const m of r.body) {
			taille += m.byteLength;
			if (taille > DOC_OCTETS_MAX) {
				tronque = true;
				break;
			}
			morceaux.push(m);
		}
	} catch (e) {
		return { statut: String(e.cause?.code ?? e.name ?? 'reseau') };
	}
	const lus = Buffer.concat(morceaux);
	const couche = coucheTexte(lus, { tronque, inflate: inflateSync });
	// La page de garde ne se cherche que dans un PDF qui porte du texte (D-185).
	const garde = couche.couche === 'oui' ? identiteDuPdf(lus, { inflate: inflateSync }) : {};
	return { statut: r.status, octets: taille, ...couche, ...sansLesNuls(garde) };
}

function sansLesNuls(objet) {
	return Object.fromEntries(Object.entries(objet).filter(([, v]) => v !== null));
}

/** Le releve d'un document budgetaire : lu une fois, puis rendu tel que l'etat le garde. */
async function releverBudget(code, doc, nouveaux) {
	const connu = etat.budgets[doc.url];
	if (connu && typeof connu.statut === 'number' && connu.statut < 500) return { ...connu, ...doc, code, issue: 'connu' };
	if (nouveaux.n >= BUDGETS_PAR_COMMUNE) return { ...doc, code, issue: 'plus-tard' };
	if (!(await permis(doc.url))) return { ...doc, code, issue: 'robots' };
	nouveaux.n++;
	const lu = await aSonTour(() => lireDocument(doc.url));
	etat.budgets[doc.url] = { jour, code, statut: lu.statut, format: lu.format, couche: lu.couche, octets: lu.octets, siret: lu.siret, exerciceImprime: lu.exerciceImprime, budgetImprime: lu.budgetImprime };
	return { ...doc, ...etat.budgets[doc.url], issue: 'lu' };
}

/** Un appel au service sous le jeton de la flotte, borne : `{ status, corps }`, ou un rejet a l'echeance. */
function poster(chemin, corps) {
	noter('service', `${chemin} ${corps.url ?? ''}`.trimEnd());
	return sousEcheance(POST_DELAI_MS, chemin, async (signal) => {
		const r = await fetch(`${options.base}${chemin}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${JETON}`, 'user-agent': AGENT_GLANE },
			body: JSON.stringify(corps),
			signal
		});
		return { status: r.status, corps: await r.json().catch(() => ({})) };
	});
}

let plafondAtteint = false;
// Un service absent (502 a la chaine) ne se martele pas : le disjoncteur suspend depots et relectures.
const disjoncteur = new Disjoncteur({ dire: (ligne) => console.error(JSON.stringify(ligne)) });
async function deposer(code, acte) {
	const deja = etat.pdfs[acte.url];
	// Un refus de lecture transitoire (delai, reseau, 5xx, motif inconnu) se redemande a un autre passage, ESSAIS_MAX fois.
	if (deja && (deja.id || deja.essais >= ESSAIS_MAX || (deja.statut === 422 && refusDeDepot(422, { erreur: deja.erreur, details: deja.detail ? [deja.detail] : [] }).definitif))) return 'connu';
	if (options.sec || plafondAtteint || !disjoncteur.pourrait()) return 'a-deposer';
	if (!(await permis(acte.url))) return 'robots';
	await tourDe(new URL(acte.url).hostname);
	// L'essai se prend une fois la place obtenue, apres les attentes : une URL interdite ne le gaspille pas, un appel engage avant l'ouverture ne part pas.
	let r;
	try {
		r = await auService(() => disjoncteur.permet() && poster('/api/depots', { type: 'acte', url: acte.url, collectivite: code, nature: acte.nature, libelle: acte.libelle }));
	} catch (e) {
		// Sans reponse, rien ne s'ecrit : le meme acte se redemande au passage suivant (200 s'il a ete date entre-temps).
		const issue = e instanceof EcheanceDepassee ? 'echeance' : 'reseau';
		disjoncteur.noter(issue);
		return issue;
	}
	if (!r) return 'a-deposer';
	disjoncteur.noter(r.status);
	const corps = r.corps;
	if (r.status === 401) throw new Error('jeton refuse');
	if (r.status === 429) plafondAtteint = true;
	// La passerelle dit le service absent, pas l'acte en cause : rien ne s'ecrit, aucun essai ne se consomme.
	if (estUnePasserelle(r.status)) return String(r.status);
	// La nature et le libelle restent pour redemander la datation a la relecture ; le jour est celui de la datation.
	if (r.status === 201 || r.status === 200) etat.pdfs[acte.url] = { jour: corps.jour ?? jour, id: corps.id, code, nature: acte.nature, ...(acte.libelle ? { libelle: acte.libelle } : {}) };
	else if (r.status !== 409 && r.status !== 429) etat.pdfs[acte.url] = { jour, statut: r.status, essais: (deja?.essais ?? 0) + 1, erreur: corps.erreur, ...(corps.details?.[0] ? { detail: String(corps.details[0]).slice(0, 200) } : {}) };
	// Un refus se compte par sa classe au releve (422-contenu, 422-delai...) : c'est la que se lit l'effet du temoin.
	return r.status === 201 ? 'depose' : r.status === 422 ? `422-${refusDeDepot(422, corps).classe}` : String(r.status);
}

/**
 * Les recus des actes de la commune encore lies (`vus`) et disparus (`absents`)
 * a ce passage ; un PDF depose avant que l'etat ne garde la commune lui revient
 * par l'adresse de son site.
 */
function passageDe(code, site, pdfs) {
	const vus = [];
	const absents = [];
	// `for in` et non `Object.entries` : une copie de tout l'etat par commune, 35 000 fois par passage.
	for (const url in etat.pdfs) {
		const e = etat.pdfs[url];
		if (!e.id || !(e.code === code || (!e.code && url.startsWith(`https://${site}/`)))) continue;
		(pdfs.has(url) ? vus : absents).push(e.id);
	}
	return { vus, absents };
}

/** Le passage d'une commune, envoye au service ; rien en lecture seche ni sans page d'actes lue en entier. */
async function noterLePassage(code, site, pdfs, lus) {
	if (options.sec || pdfs.size === 0 || lus.some((s) => s !== 200)) return 'passage-non';
	const { vus, absents } = passageDe(code, site, pdfs);
	if (vus.length + absents.length === 0) return 'passage-vide';
	try {
		let statut = 200;
		for (const lot of lotsDuPassage(vus, absents)) {
			const r = await auService(() => poster('/api/passages', lot));
			if (r.status !== 200) statut = r.status;
		}
		return `passage-${statut}`;
	} catch {
		// Le passage d'une commune perdu ne coute que son etat d'un jour : la glane continue.
		return 'passage-erreur';
	}
}

async function glanerCommune(code, [hote, prefixe], arret) {
	// Passee l'echeance de la commune, plus aucune lecture ni aucun depot : l'ouvrier est deja sur la suivante.
	const lire = tantQue(arret, page);
	const releverLeBudget = tantQue(arret, releverBudget);
	const deposerLActe = tantQue(arret, deposer);
	const noterLeSien = tantQue(arret, noterLePassage);
	const sites = [[hote, prefixe]];
	const ligne = { code, site: `${hote}${prefixe}`, accueil: '', page: '', pdfs: 0, actes: 0, deposes: 0, autres: '', budgets: 0, genres: '', pageBudget: '' };
	const lus = [];
	const accueil = await lire(`https://${hote}${prefixe}/`, lus);
	ligne.accueil = String(accueil.statut);
	const pdfs = new Map();
	const telechargements = new Map();
	const ajouter = (liens) => {
		pdfsDe(liens, sites).forEach((l) => pdfs.has(l.href) || pdfs.set(l.href, l));
		releverSeulement(liens);
	};
	const releverSeulement = (liens) => telechargementsDe(liens, sites).forEach((l) => telechargements.has(l.href) || telechargements.set(l.href, l));
	releverSeulement(accueil.liens);
	const lues = new Set([`https://${hote}${prefixe}/`]);
	const budgetsAVoir = new Map(pagesBudget(accueil.liens, { sites, ici: `https://${hote}${prefixe}/` }).map((l) => [l.href, l]));
	for (const candidate of pagesCandidates(accueil.liens, { sites, ici: `https://${hote}${prefixe}/` })) {
		lues.add(candidate.href);
		const p = await lire(candidate.href, lus);
		const avant = pdfs.size;
		ajouter(p.liens);
		pagesBudget(p.liens, { sites, ici: candidate.href, max: 1 }).forEach((l) => budgetsAVoir.has(l.href) || budgetsAVoir.set(l.href, l));
		if (pdfs.size === avant)
			for (const suite of pagesCandidates(p.liens, { sites, ici: candidate.href, max: 2, plancher: 3 })) {
				lues.add(suite.href);
				ajouter((await lire(suite.href, lus)).liens);
			}
		if (pdfs.size > avant && !ligne.page) ligne.page = candidate.href;
	}
	// Les pages « budget / finances » ne comptent pas dans le passage des actes : leurs lectures restent a part.
	const lusBudget = [];
	for (const [href] of [...budgetsAVoir].slice(0, 3)) {
		if (lues.has(href)) continue;
		lues.add(href);
		const avant = telechargements.size;
		const p = await lire(href, lusBudget);
		releverSeulement(p.liens);
		if (telechargements.size === avant)
			for (const suite of pagesBudget(p.liens, { sites, ici: href, max: 2 }).filter((l) => !lues.has(l.href))) {
				lues.add(suite.href);
				releverSeulement((await lire(suite.href, lusBudget)).liens);
			}
		if (telechargements.size > avant && !ligne.pageBudget) ligne.pageBudget = href;
	}
	const nouveaux = { n: 0 };
	const genres = new Set();
	for (const doc of [...telechargements.values()].map(documentBudgetaireDe).filter(Boolean)) {
		const releve = await releverLeBudget(code, doc, nouveaux);
		fs.appendFileSync(detailBudgets, `${JSON.stringify(releve)}\n`);
		ligne.budgets++;
		genres.add(doc.genre);
	}
	ligne.genres = [...genres].sort().join(',');
	ligne.pdfs = pdfs.size;
	const actes = [...pdfs.values()].map(acteDuLien).filter(Boolean);
	ligne.actes = actes.length;
	const issues = {};
	let tentes = 0;
	for (const acte of actes) {
		if (tentes >= Number(options['par-commune'])) break;
		const issue = await deposerLActe(code, acte);
		fs.appendFileSync(detail, `${JSON.stringify({ code, ...acte, issue })}\n`);
		if (issue !== 'connu') tentes++;
		issues[issue] = (issues[issue] ?? 0) + 1;
	}
	ligne.deposes = issues.depose ?? 0;
	issues[await noterLeSien(code, `${hote}${prefixe}`, pdfs, lus)] = 1;
	ligne.autres = Object.entries(issues)
		.filter(([k]) => k !== 'depose')
		.map(([k, n]) => `${k}:${n}`)
		.join(' ');
	return ligne;
}

/** Redemande la datation d'un acte deja date : le service relit sa source (D-193). */
async function relire(url, e) {
	const hote = new URL(url).hostname;
	if (refuses.has(hote)) return 'refuse';
	if (!disjoncteur.pourrait()) return 'a-relire';
	if (!(await permis(url))) return 'robots';
	await tourDe(hote);
	let r;
	try {
		r = await auService(() => disjoncteur.permet() && poster('/api/depots', { type: 'acte', url, collectivite: e.code, nature: e.nature, ...(e.libelle ? { libelle: e.libelle } : {}) }));
	} catch (err) {
		disjoncteur.noter(err instanceof EcheanceDepassee ? 'echeance' : 'reseau');
		return 'reseau';
	}
	if (!r) return 'a-relire';
	disjoncteur.noter(r.status);
	const corps = r.corps;
	if (r.status === 401) throw new Error('jeton refuse');
	const issue = issueDeRelecture(r.status, corps);
	if (!issue) return String(r.status);
	e.relu = jour;
	if (issue === 'remplace' || (issue === 'inchange' && corps.id)) e.id = corps.id;
	return issue;
}

/** Les actes nommes dans les releves des passages, pour ceux que l'etat garde sans leur nature. */
async function completerLesNatures() {
	// Une nature absente des releves reste null : l'acte ne se relit pas et les releves ne se relisent pas a chaque passage.
	const sans = Object.values(etat.pdfs).filter((e) => e.id && e.nature === undefined);
	if (!sans.length) return;
	for (const nom of fs.readdirSync(options.etat).filter((n) => /^glane-\d{4}-\d{2}-\d{2}-actes\.jsonl$/.test(n)))
		for await (const ligne of lignesDe(path.join(options.etat, nom))) {
			if (!ligne) continue;
			const a = JSON.parse(ligne);
			const e = etat.pdfs[a.url];
			if (e?.id && !e.nature) Object.assign(e, { nature: a.nature, ...(a.libelle ? { libelle: a.libelle } : {}), code: e.code ?? a.code });
		}
	for (const e of sans) e.nature ??= null;
}

const relectures = {};
if (!options.sec && Number(options.relectures) > 0) {
	await completerLesNatures();
	const file = aRelire(etat.pdfs, { jour, jours: Number(options['relecture-jours']), max: Number(options.relectures), parCommune: Number(options['par-commune']) });
	const jusqua = Date.now() + RELECTURES_ATTENTE_MS;
	const detailRelectures = path.join(options.etat, `glane-${jour}-relectures.jsonl`);
	let i = 0;
	const relecteur = async (qui) => {
		while (i < file.length) {
			const [url, e] = file[i++];
			const issue = await ouvrierCourant.run(`r${qui}`, () => relireSansPasserSonTour(() => relire(url, e), { disjoncteur, jusqua }));
			sentinelle.liberer(`r${qui}`);
			fs.appendFileSync(detailRelectures, `${JSON.stringify({ code: e.code, url, recu: e.id, issue })}\n`);
			relectures[issue] = (relectures[issue] ?? 0) + 1;
		}
	};
	await Promise.all(Array.from({ length: Number(options.relecteurs) }, (_, qui) => relecteur(qui)));
	sauver();
	console.log(JSON.stringify({ relectures }));
}

const communes = [];
const seules = options.communes ? new Set(options.communes.split(',').map((c) => c.trim())) : null;
const departements = options.departements === 'tous' ? Object.keys(DEPARTEMENTS) : options.departements.split(',').map((d) => d.trim());
// L'annuaire se lit sous la meme echeance qu'un appel au service : aucun appel sans delai.
async function annuaireDe(dep) {
	return sousEcheance(POST_DELAI_MS, `annuaire ${dep}`, async (signal) => {
		const r = await fetch(`${options.base}/annuaire/insee-${dep}.json`, { headers: { 'user-agent': AGENT_GLANE }, signal });
		if (!r.ok) throw new Error(String(r.status));
		return r.json();
	});
}
for (const dep of departements) {
	let fragment;
	try {
		fragment = await annuaireDe(dep);
	} catch (e) {
		console.error(`annuaire ${dep} : ${e.message}`);
		continue;
	}
	for (const [code, sites] of Object.entries(fragment)) if (!seules || seules.has(code)) communes.push([code, sites[0]]);
}
const releve = path.join(options.etat, `glane-${jour}.tsv`);
// Un passage relance le meme jour reprend apres les communes deja inscrites au releve.
const dejaLues = fs.existsSync(releve) ? communesDuReleve(fs.readFileSync(releve, 'utf8')) : new Set();
if (dejaLues.size) console.log(JSON.stringify({ reprise: dejaLues.size }));
// Le plafond de depots du jour va d'abord aux communes qui n'ont encore aucun acte au registre.
const aLire = enLargeurDAbord(communes.filter(([code]) => !dejaLues.has(code)), etat.pdfs);
const max = Number(options['communes-max']);
const file = max > 0 ? aLire.slice(0, max) : aLire;
const servies = communesServies(etat.pdfs);
console.log(JSON.stringify({ aLire: aLire.length, sansDepot: aLire.filter(([code]) => !servies.has(code)).length }));
const detail = path.join(options.etat, `glane-${jour}-actes.jsonl`);
const detailBudgets = path.join(options.etat, `glane-${jour}-budgets.jsonl`);
if (!fs.existsSync(releve)) fs.writeFileSync(releve, 'code\tsite\taccueil\tpage\tpdfs\tactes\tdeposes\tautres\tbudgets\tgenres\tpage_budget\n');
let suivant = 0;
const totaux = { communes: 0, avecPage: 0, pdfs: 0, actes: 0, deposes: 0, avecBudgets: 0, budgets: 0 };
async function ouvrier(qui) {
	while (suivant < file.length) {
		const [code, site] = file[suivant++];
		let ligne;
		try {
			ligne = await ouvrierCourant.run(qui, () => sousEcheance(COMMUNE_MS, `commune ${code}`, (arret) => glanerCommune(code, site, arret)));
		} catch (e) {
			if (e.message === 'jeton refuse') throw e;
			ligne = { code, site: site.join(''), accueil: e instanceof EcheanceDepassee ? 'echeance' : 'erreur', page: '', pdfs: 0, actes: 0, deposes: 0, autres: String(e.message).slice(0, 80), budgets: 0, genres: '', pageBudget: '' };
		}
		sentinelle.liberer(qui);
		fs.appendFileSync(releve, `${[ligne.code, ligne.site, ligne.accueil, ligne.page, ligne.pdfs, ligne.actes, ligne.deposes, ligne.autres, ligne.budgets, ligne.genres, ligne.pageBudget].join('\t')}\n`);
		totaux.communes++;
		totaux.avecPage += ligne.page ? 1 : 0;
		totaux.pdfs += ligne.pdfs;
		totaux.actes += ligne.actes;
		totaux.deposes += ligne.deposes;
		totaux.avecBudgets += ligne.budgets ? 1 : 0;
		totaux.budgets += ligne.budgets;
		if (totaux.communes % COMMUNES_PAR_REPARTITEUR === 0) renouvelerLesConnexions();
		if (totaux.communes % 20 === 0) {
			sauver();
			console.log(JSON.stringify(totaux));
		}
	}
}
await Promise.all(Array.from({ length: Number(options.paralleles) }, (_, qui) => ouvrier(qui)));
arreterLaVeille();
sauver();
console.log(JSON.stringify({ ...totaux, relectures, plafondAtteint }));
// Tout est ecrit : si un thread du pool reste coince, le processus ne finirait jamais (src/garde-arret.mjs).
armerLaGardeDArret(ARRET_MS);
