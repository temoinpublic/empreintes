import test from 'node:test';
import assert from 'node:assert/strict';
import { fichiersDeLaPreuve, HOTE_CHANGEDON, instantDuTour, jourEn, parChangedon, servirVerify, SourceIndisponible } from '../src/verify.mjs';
import { onRequestGet } from '../functions/verify/[[chemin]].js';

// Une empreinte reelle du registre : l'agrement MiCA vu le 2026-12-07 (index/32.json du 2026-12-09).
const SHA = '32d40f665d7548ca1c8c74ac5be55ad76e8cac5619ef7b10976a3b7e556fbd8b';
const VU = { cle: 'amf-psan', jour: '2026-12-07', premier: '20261207T101444Z', dernier: '20261208T041446Z' };
const TOUR = { id: '20261207T101444Z', racine: 'ab'.repeat(32), ots: 'bitcoin', bloc: 975000, fichiers: ['20261207T101444Z.json', '20261207T101444Z.racine.ots'] };
const ACTIFS = { [`/index/32.json`]: { [SHA]: [VU] }, '/tours.json': { tours: [TOUR] } };

const lecteurs = (deposees = {}) => ({
	lireJson: async (chemin) => ACTIFS[chemin] ?? null,
	lireFichier: async (chemin) => new Response(`fichier ${chemin}`),
	lignesDeposees: async (e) => deposees[e] ?? []
});
const par = (chemin, hote = HOTE_CHANGEDON) => new Request(`https://temoinpublic.fr${chemin}`, { headers: { 'x-forwarded-host': hote } });

test('la page d une empreinte reelle rend 200 et sa date sous changedon, sans nommer temoin', async () => {
	const r = await servirVerify(par(`/verify/${SHA}`), lecteurs());
	assert.equal(r.status, 200);
	const corps = await r.text();
	assert.match(corps, /first seen on 7 December 2026/);
	assert.match(corps, /2026-12-07 10:14 UTC/);
	assert.match(corps, /mempool\.space\/block\/975000/);
	assert.match(corps, /href="\/verify\/files\/20261207T101444Z\.racine\.ots"/);
	assert.match(corps, /<link rel="canonical" href="https:\/\/changedon\.com\/verify\/32d40f66/);
	assert.doesNotMatch(corps, /temoin|témoin|datumszeuge/i);
});

test('aucune reponse sous changedon ne porte le nom ni le domaine de l edition francaise', async () => {
	const depose = { ['cd'.repeat(32)]: [{ jour: '2026-12-08', place: 3, recu: 'r-1' }] };
	const chemins = ['/verify', '/verify/', `/verify/${SHA.toUpperCase()}/`, `/verify/${'cd'.repeat(32)}`, `/verify/${'0'.repeat(64)}`, '/verify/pas-une-empreinte', '/verify/files/../secret'];
	for (const c of chemins) {
		const r = await servirVerify(par(c), lecteurs(depose));
		assert.doesNotMatch(await r.text(), /temoin|témoin|datumszeuge/i, c);
	}
	assert.equal((await servirVerify(par(`/verify/${'0'.repeat(64)}`), lecteurs())).status, 404);
	assert.equal((await servirVerify(par('/verify/files/../secret'), lecteurs())).status, 404);
	const depot = await servirVerify(par(`/verify/${'cd'.repeat(32)}`), lecteurs(depose));
	assert.equal(depot.status, 200);
	assert.match(await depot.text(), /Deposited on 8 December 2026[\s\S]*r-1/);
});

test('le formulaire renvoie vers la page de l empreinte, les fichiers de preuve passent tels quels', async () => {
	const r = await servirVerify(par(`/verify?sha=${SHA.toUpperCase()}`), lecteurs());
	assert.equal(r.status, 303);
	assert.equal(r.headers.get('location'), `/verify/${SHA}`);
	assert.equal((await servirVerify(par('/verify?sha=court'), lecteurs())).status, 200);
	const f = await servirVerify(par('/verify/files/20261207T101444Z.racine.ots'), lecteurs());
	assert.equal(await f.text(), 'fichier /empreintes/20261207T101444Z.racine.ots');
});

test('un tour sans fichier ni ancrage, ou absent de la liste, se dit sans casser la page', async () => {
	const sansTour = { ...lecteurs(), lireJson: async (c) => (c === '/tours.json' ? null : ACTIFS[c]), lignesDeposees: async () => null };
	assert.match(await (await servirVerify(par(`/verify/${SHA}`), sansTour)).text(), /none yet/);
	const calendrier = { ...lecteurs(), lireJson: async (c) => (c === '/tours.json' ? { tours: [{ ...TOUR, ots: 'calendrier', fichiers: undefined }] } : ACTIFS[c]) };
	assert.match(await (await servirVerify(par(`/verify/${SHA}`), calendrier)).text(), /Bitcoin block pending/);
});

test('hors de changedon, la verification anglaise n existe pas', async () => {
	assert.equal(await servirVerify(new Request(`https://temoinpublic.fr/verify/${SHA}`), lecteurs()), null);
	assert.equal(await servirVerify(par(`/verify/${SHA}`, 'datumszeuge.de'), lecteurs()), null);
	assert.ok(parChangedon(new Request('https://changedon.com/verify')));
	assert.ok(parChangedon(new Request('https://temoinpublic.fr/verify', { headers: { 'x-changedon-host': 'changedon.com' } })));
	assert.equal(jourEn('2026-01-31'), '31 January 2026');
	assert.equal(instantDuTour('20261208T041446Z'), '2026-12-08 04:14 UTC');
});

test('la Function lit les actifs et la base, et rend le 404 du site hors changedon', async () => {
	const env = {
		ASSETS: { fetch: async (url) => (url.pathname in ACTIFS ? Response.json(ACTIFS[url.pathname]) : url.pathname === '/404' ? new Response('404 fr', { status: 200 }) : new Response('', { status: 404 })) },
		DEPOTS: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) }
	};
	const ok = await onRequestGet({ request: par(`/verify/${SHA}`), env });
	assert.equal(ok.status, 200);
	const sansBase = await onRequestGet({ request: par(`/verify/${SHA}`), env: { ASSETS: env.ASSETS } });
	assert.equal(sansBase.status, 200);
	const ailleurs = await onRequestGet({ request: new Request(`https://temoinpublic.fr/verify/${SHA}`), env });
	assert.equal(ailleurs.status, 404);
	assert.equal(await ailleurs.text(), '404 fr');
});

test('une source en panne ne rend jamais « Not in the register » : 503 sans cache', async () => {
	const inconnue = `/verify/${'0'.repeat(64)}`;
	const enPanne = { ...lecteurs(), lireJson: async () => { throw new SourceIndisponible('/index/00.json : 503'); } };
	const r = await servirVerify(par(inconnue), enPanne);
	assert.equal(r.status, 503);
	assert.equal(r.headers.get('cache-control'), 'no-store');
	assert.doesNotMatch(await r.text(), /Not in the register/);
	const sansDepots = await servirVerify(par(inconnue), { ...lecteurs(), lignesDeposees: async () => null });
	assert.equal(sansDepots.status, 503);
	const baseEnPanne = await servirVerify(par(inconnue), { ...lecteurs(), lignesDeposees: async () => { throw new Error('D1'); } });
	assert.equal(baseEnPanne.status, 503);
	// Une part d'index absente (404) reste une recherche negative.
	assert.equal((await servirVerify(par(inconnue), lecteurs())).status, 404);
});

test('la Function distingue un index absent d un index qui ne repond pas', async () => {
	const DEPOTS = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
	const reponse = (status) => ({ ASSETS: { fetch: async (url) => (url.pathname === '/tours.json' ? Response.json({ tours: [] }) : new Response('', { status })) }, DEPOTS });
	assert.equal((await onRequestGet({ request: par(`/verify/${'0'.repeat(64)}`), env: reponse(404) })).status, 404);
	assert.equal((await onRequestGet({ request: par(`/verify/${'0'.repeat(64)}`), env: reponse(500) })).status, 503);
});

test('un tour en delta propose son releve plein et la cle qui signe sa racine, et le relais les sert', async () => {
	const delta = { id: '20261207T101444Z', base: '20261207T041444Z', fichiers: ['20261207T101444Z.delta.json', '20261207T101444Z.racine', '20261207T101444Z.racine.slh'] };
	const proposes = fichiersDeLaPreuve(delta);
	assert.ok(proposes.includes('20261207T041444Z.json'), 'le releve plein');
	assert.ok(proposes.includes('cle-slh-dsa.pub'), 'la cle post-quantique');
	for (const nom of proposes) {
		const r = await servirVerify(par(`/verify/files/${nom}`), lecteurs());
		assert.equal(await r.text(), `fichier /empreintes/${nom}`, nom);
	}
	assert.deepEqual(fichiersDeLaPreuve(TOUR), TOUR.fichiers);
	// La base du jour est elle-meme en delta : sa base suit, jusqu'au releve plein.
	const parId = new Map([['20261207T041444Z', { id: '20261207T041444Z', base: '20261201T041444Z' }], ['20261201T041444Z', { id: '20261201T041444Z', base: null }]]);
	assert.deepEqual(fichiersDeLaPreuve({ ...delta, fichiers: ['20261207T101444Z.delta.json'] }, parId), ['20261207T101444Z.delta.json', '20261207T041444Z.delta.json', '20261201T041444Z.json']);
	const sansFin = new Map(Array.from({ length: 20 }, (_, i) => [`t${i}`, { id: `t${i}`, base: `t${i + 1}` }]));
	assert.equal(fichiersDeLaPreuve({ id: 'y', base: 't0', fichiers: [] }, sansFin).length, 8, 'une chaine qui ne finit pas s arrete');
	assert.equal((await servirVerify(par('/verify/files/cle-autre.pub'), lecteurs())).status, 404);
});
