// La verification d'une empreinte sous changedon.com (D-433) : meme registre,
// memes recus, en anglais et a la marque changedon, sans nommer l'edition
// francaise. Le relais Caddy de changedon.com envoie `/verify*` ici avec
// `X-Forwarded-Host: changedon.com` ; tout autre hote recoit un 404. Le verdict
// se lit sur l'index et la liste des tours, jamais en relisant un releve entier
// (trop lourd pour une Function) : les fichiers de preuve restent servis tels
// quels sous `/verify/files/`.

import { cleSlhDuTour } from './slh.mjs';

export const HOTE_CHANGEDON = 'changedon.com';
const SITE = `https://${HOTE_CHANGEDON}`;
const HEX64 = /^[0-9a-f]{64}$/;
const FICHIER = /^([0-9TZ]{16}\.(json|delta\.json|racine|racine\.jws|racine\.ots|racine\.slh|racine\.tsr)|cle-slh-dsa(-\d+)?\.pub)$/;

/** Une source du verdict qui ne repond pas : le verdict n'est pas « absent », il n'est pas rendu. */
export class SourceIndisponible extends Error {}

/** Vrai quand la requete arrive par le relais de changedon.com. */
export function parChangedon(request) {
	// Cloudflare ne laisse pas passer `X-Forwarded-Host` jusqu'a la Function : le relais pose aussi son propre en-tete.
	const transmis = String(request.headers.get('x-changedon-host') ?? request.headers.get('x-forwarded-host') ?? '').toLowerCase();
	return transmis === HOTE_CHANGEDON || new URL(request.url).hostname.toLowerCase() === HOTE_CHANGEDON;
}

const echapper = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const MOIS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** « 7 December 2026 » pour `2026-12-07`. */
export const jourEn = (jour) => {
	const [a, m, j] = jour.split('-').map(Number);
	return `${j} ${MOIS[m - 1]} ${a}`;
};

/** « 2026-12-07 10:14 UTC » pour l'identifiant de tour `20261207T101444Z`. */
export const instantDuTour = (id) => `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)} ${id.slice(9, 11)}:${id.slice(11, 13)} UTC`;

const fichier = (nom) => `<a href="/verify/files/${echapper(nom)}">${echapper(nom)}</a>`;
const ligne = (terme, valeur) => `<div><dt>${terme}</dt><dd>${valeur}</dd></div>`;

function ancrage(tour) {
	if (tour?.ots === 'bitcoin' && tour.bloc) return `Bitcoin block <a href="https://mempool.space/block/${tour.bloc}">${tour.bloc}</a>`;
	return tour?.ots === 'calendrier' ? 'OpenTimestamps calendars, Bitcoin block pending' : 'none yet';
}

/**
 * Les fichiers qui suffisent a relire la preuve d'un tour : les siens, les
 * releves dont un tour publie en delta se reconstruit (sa base, et la base de
 * sa base quand elle est elle-meme en delta, jusqu'au releve plein), et la cle
 * post-quantique qui signe sa racine. `parId` : les resumes de `/tours.json`.
 */
export function fichiersDeLaPreuve(tour, parId = new Map()) {
	const siens = tour?.fichiers ?? [];
	const base = [];
	for (let id = tour?.base; id && base.length < 8; id = parId.get(id)?.base) base.push(parId.get(id)?.base ? `${id}.delta.json` : `${id}.json`);
	const cle = siens.includes(`${tour?.id}.racine.slh`) ? cleSlhDuTour(tour.id) : null;
	return [...new Set([...siens, ...base, ...(cle ? [cle.fichier] : [])])];
}

/** Un constat : le jour ou l'empreinte a ete vue, le tour qui l'a inscrite, sa racine et ses fichiers. */
function constat(vu, tour, parId) {
	const preuves = fichiersDeLaPreuve(tour, parId).map(fichier).join(', ');
	return `<article class="ok">
<h2>Seen on ${jourEn(vu.jour)}</h2>
<dl>
${ligne('Object', `<code>${echapper(vu.cle)}</code>`)}
${ligne('First recorded', instantDuTour(vu.premier))}
${ligne('Last recorded', instantDuTour(vu.dernier))}
${tour ? ligne('Journal root', `<code>${echapper(tour.racine)}</code>`) : ''}
${ligne('Anchor', ancrage(tour))}
${preuves ? ligne('Proof files', preuves) : ''}
</dl>
</article>`;
}

const depot = (l) => `<article class="ok">
<h2>Deposited on ${jourEn(l.jour)}</h2>
<dl>${ligne('Receipt', `<code>${echapper(l.recu)}</code>`)}${ligne('Position', String(l.place))}</dl>
</article>`;

function page({ titre, corps, canonique }) {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${echapper(titre)} | changedon</title>
<link rel="canonical" href="${SITE}${canonique}">
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}code{word-break:break-all;font-size:.9em}dt{font-weight:600;margin-top:.6rem}dd{margin:0}article{border:1px solid #2a7d4f;padding:.2rem 1rem;margin:1.2rem 0}article.ko{border-color:#b3261e}header a{color:inherit;font-weight:700;text-decoration:none}input{width:100%;font:inherit;padding:.4rem}</style>
</head>
<body>
<header><a href="${SITE}/">changedon</a></header>
<main>
<h1>${echapper(titre)}</h1>
${corps}
</main>
<footer><p><a href="/verify">Verify another SHA-256</a> | <a href="mailto:contact@changedon.com">contact@changedon.com</a></p></footer>
</body>
</html>
`;
}

const FORMULAIRE = `<form method="get" action="/verify"><label for="sha">SHA-256 of the file</label><input id="sha" name="sha" pattern="[0-9a-fA-F]{64}" required><button type="submit">Verify</button></form>`;

const html = (statut, corps, cache = 'public, max-age=60') => new Response(corps, { status: statut, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cache } });

const indisponible = (canonique) =>
	html(503, page({ titre: 'Register unavailable', canonique, corps: `<article class="ko"><p>The register could not be read right now. No verdict is given: try again in a minute.</p></article>${FORMULAIRE}` }), 'no-store');

/**
 * Le verdict d'une empreinte : 200 et ses dates si le registre la porte, 404 sinon,
 * 503 sans cache quand une source ne repond pas (`lireJson` leve, ou les depots
 * ne se lisent pas) : une panne ne se rend jamais « Not in the register ».
 */
export async function pageDeVerification(empreinte, { lireJson, lignesDeposees }) {
	const canonique = `/verify/${empreinte}`;
	let lu;
	try {
		lu = await Promise.all([lireJson(`/index/${empreinte.slice(0, 2)}.json`), lireJson('/tours.json'), lignesDeposees(empreinte)]);
	} catch {
		return indisponible(canonique);
	}
	const [index, tours, deposees] = lu;
	const vus = index?.[empreinte] ?? [];
	const lignes = deposees ?? [];
	if (vus.length === 0 && deposees === null) return indisponible(canonique);
	if (vus.length === 0 && lignes.length === 0) {
		return html(404, page({ titre: 'Not in the register', canonique, corps: `<article class="ko"><p>No record of <code>${empreinte}</code>.</p></article>${FORMULAIRE}` }));
	}
	const parId = new Map((tours?.tours ?? []).map((t) => [t.id, t]));
	const premier = [...vus.map((v) => v.jour), ...lignes.map((l) => l.jour)].sort()[0];
	const corps = `<p><code>${empreinte}</code></p>${lignes.map(depot).join('')}${vus.map((v) => constat(v, parId.get(v.premier), parId)).join('')}`;
	return html(200, page({ titre: `Dated proof: first seen on ${jourEn(premier)}`, canonique, corps }));
}

/**
 * La reponse a `/verify`, `/verify/<sha256>` et `/verify/files/<nom>` ; null quand
 * la requete n'arrive pas par changedon.com (la Function rend alors un 404).
 */
export async function servirVerify(request, { lireJson, lireFichier, lignesDeposees }) {
	if (!parChangedon(request)) return null;
	const url = new URL(request.url);
	const reste = url.pathname.replace(/^\/verify\/?/, '');
	const demandee = url.searchParams.get('sha')?.trim().toLowerCase();
	if (reste === '' && demandee && HEX64.test(demandee)) return new Response(null, { status: 303, headers: { location: `/verify/${demandee}` } });
	if (reste === '') return html(200, page({ titre: 'Verify a SHA-256', canonique: '/verify', corps: FORMULAIRE }));
	if (reste.startsWith('files/')) {
		const nom = reste.slice('files/'.length);
		return FICHIER.test(nom) ? lireFichier(`/empreintes/${nom}`) : html(404, page({ titre: 'Not found', canonique: '/verify', corps: FORMULAIRE }));
	}
	const empreinte = reste.replace(/\/$/, '').toLowerCase();
	if (!HEX64.test(empreinte)) return html(404, page({ titre: 'Not a SHA-256', canonique: '/verify', corps: FORMULAIRE }));
	return pageDeVerification(empreinte, { lireJson, lignesDeposees });
}
