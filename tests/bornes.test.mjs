// Les bornes du service, lecteur par lecteur.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { baseDeTest } from './d1.mjs';
import { INSCRIPTIONS_PAR_VISITEUR } from '../src/attente.mjs';
import { CORPS_MAX } from '../src/corps.mjs';
import { DEPOTS_PAR_ADRESSE } from '../src/depot.mjs';
import { lireFlux } from '../src/flux.mjs';
import { liensDe, robotsPermet, texteDuHtml } from '../src/glane.mjs';
import { creerLesVersions, reponse } from '../src/memento.mjs';
import { verifierSignatureDuDeposant } from '../src/origine.mjs';
import { MARQUE_DES_ACTES, avecLesActes } from '../src/pages.mjs';
import { bilanPublic, deposer } from '../src/service.mjs';
import { ESSAIS_PAR_VISITEUR, inscrireFlux } from '../src/suivi.mjs';
import { contenuAdmis, texteDeLaPage, visiteurDe } from '../src/temoin.mjs';
import { ETENDUE, lireLeTexte, texteImprime } from '../src/textepdf.mjs';
import { onRequestPost as apiAttente } from '../functions/api/attente.js';
import { onRequestPost as apiDepots } from '../functions/api/depots.js';
import { onRequestPost as apiFlux } from '../functions/api/flux.js';
import { onRequestPost as mcp } from '../functions/mcp.js';

const H = 'a'.repeat(64);
const LE_12 = new Date('2026-10-12T12:00:00Z');
const encoder = (t) => new TextEncoder().encode(t);

/** Joue `travail` et tient qu'il finit en moins de deux secondes. */
function vite(nom, travail) {
	const debut = performance.now();
	const rendu = travail();
	assert.ok(performance.now() - debut < 2000, `${nom} : ${Math.round(performance.now() - debut)} ms`);
	return rendu;
}

const page = (html) => contenuAdmis({ annoncees: ['https://x.fr/'], type: 'text/html', octets: encoder(`<html>${html}`) });

test('lecture d une page : bornes et cas limites', () => {
	assert.deepEqual(vite('chevrons', () => page('<'.repeat(200_000))), { ok: true });
	vite('champs', () => page('<input '.repeat(70_000)));
	vite('scripts', () => page('a<script></script>'.repeat(25_000)));
	assert.equal(texteDeLaPage('<p>un</p><script>x</script><style>y</style> deux < trois'), 'un deux < trois');
	assert.equal(texteDeLaPage('un<script>jamais ferme'), 'un');
	assert.match(page(`${' '.repeat(600)}<input name=a><input class="b" type="password">`).refus, /connexion/);
});

test('lecture d un flux : bornes et cas limites', () => {
	const canal = (contenu) => `<rss version="2.0"><channel>${contenu}</channel></rss>`;
	vite('entrees', () => lireFlux(canal('<item></item>'.repeat(60_000)), 'https://x.fr/'));
	vite('sections', () => lireFlux(canal(`<item>${'<![CDATA[]]>'.repeat(60_000)}</item>`), 'https://x.fr/'));
	const { entrees } = lireFlux(canal('<item><!-- </item> --><guid>1</guid><title><![CDATA[a </title> b]]></title></item>'), 'https://x.fr/');
	assert.deepEqual(entrees.map((e) => [e.id, e.titre]), [['1', 'a </title> b']]);
	assert.throws(() => lireFlux(canal('<item>'), 'https://x.fr/'), /item non ferme/);
});

test('lecture des images en ligne d un PDF : bornes et cas limites', () => {
	vite('images', () => texteImprime(`BT ${'ID \x00 EI \x00 '.repeat(20_000)}`));
	vite('dictionnaires', () => texteImprime(`BI ${'ID EI a '.repeat(80_000)}`));
	vite('longueurs', () => texteImprime(`${'BI /L 700000 ID '.repeat(20_000)}${' '.repeat(1_000_000)}`));
	assert.equal(texteImprime(`BT (a) Tj BI /W 1 ID \x00 EI \x01 EI (b) Tj ${' '.repeat(32)}BI ID \x02 EI (c) Tj ET`), 'abc');
});

test('le total en clair d un PDF compte chaque flux', async () => {
	const bombe = deflateSync(Buffer.alloc(17 * 1024 * 1024, 32)).toString('latin1');
	const objet = `4 0 obj\n<< /Filter /FlateDecode /Length ${bombe.length} >>\nstream\n${bombe}\nendstream\nendobj\n`;
	const etendue = async (n) => (await lireLeTexte(Buffer.from(`%PDF-1.4\n${objet.repeat(n)}`, 'latin1'))).etendue;
	assert.equal(await etendue(1), ETENDUE.partielle);
	assert.equal(await etendue(5), ETENDUE.inconnue);
});

test('lecture des liens et des regles d un site : bornes et cas limites', () => {
	vite('liens ouverts', () => liensDe('<a>'.repeat(150_000), 'https://x.fr/'));
	vite('liens sans fin', () => liensDe('<a '.repeat(150_000), 'https://x.fr/'));
	vite('chevrons', () => texteDuHtml('<'.repeat(200_000)));
	const permet = (motif, chemin) => robotsPermet([{ permis: false, motif }], `https://x.fr${chemin}`);
	assert.equal(vite('motif', () => permet(`/${'*a'.repeat(12)}b`, `/${'a'.repeat(60)}`)), true);
	for (const [motif, chemin] of [['/a', '/ab'], ['/a$', '/a'], ['/*.pdf$', '/x.pdf/y.pdf'], ['/a*b*c', '/a1b2c3'], ['/*', '/x'], ['/a*$', '/abc']]) assert.equal(permet(motif, chemin), false, `${motif} ${chemin}`);
	for (const [motif, chemin] of [['/a$', '/ab'], ['/*.pdf$', '/x.pdf?y'], ['/a*b*c', '/acb'], ['/ab*b$', '/ab'], ['/b', '/a']]) assert.equal(permet(motif, chemin), true, `${motif} ${chemin}`);
});

test('le plafond d un visiteur, en IPv4 et en IPv6', async () => {
	assert.equal(visiteurDe('2a01:e0a:1:2:3:4:5:6'), '2a01:e0a:1:2::/64');
	assert.equal(visiteurDe('2a01:e0a:1:2::1'), visiteurDe('2a01:0e0a:0001:0002:ffff::9'));
	assert.notEqual(visiteurDe('2a01:e0a:1:2::1'), visiteurDe('2a01:e0a:1:3::1'));
	assert.deepEqual(['93.184.216.34', '::ffff:93.184.216.34', 'inconnue'].map(visiteurDe), ['93.184.216.34', '93.184.216.34', 'inconnue']);
	const db = baseDeTest();
	const depot = (adresse) => deposer({ db, corps: { sha256: H }, adresse, maintenant: LE_12 });
	for (let i = 0; i < DEPOTS_PAR_ADRESSE; i++) assert.equal((await depot(`2a01:e0a:1:2::${i.toString(16)}`)).statut, 201);
	assert.equal((await depot('2a01:e0a:1:2:ffff::1')).statut, 429);
	assert.equal((await depot('2a01:e0a:1:3::1')).statut, 201);
});

test('le plafond des inscriptions de flux, hors du bilan des deposants', async () => {
	const db = baseDeTest();
	let lectures = 0;
	const temoin = async () => {
		lectures++;
		throw new Error('la source a repondu 404');
	};
	const essai = (i, adresse, maintenant = LE_12) => inscrireFlux({ db, corps: { url: `https://x.fr/${i}` }, adresse, maintenant, temoin });
	for (let i = 0; i < ESSAIS_PAR_VISITEUR; i++) assert.equal((await essai(i, '93.184.216.34')).statut, 422);
	assert.equal((await essai('trop', '93.184.216.34')).statut, 429);
	assert.equal(lectures, ESSAIS_PAR_VISITEUR);
	assert.equal((await essai('autre', '93.184.216.35')).statut, 422);
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM compte WHERE adresse LIKE '%93.184%'").get().n, 0);
	assert.deepEqual((await bilanPublic({ db })).jours, []);
	assert.equal((await essai('demain', '93.184.216.34', new Date('2026-10-13T12:00:00Z'))).statut, 422);
	assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM bilan').get().n, 0);
});

test('le plafond des inscriptions a une liste d attente', async () => {
	const env = { DEPOTS: baseDeTest() };
	const inscrire = async (i, ip) => (await apiAttente({ env, request: new Request('https://temoinpublic.fr/api/attente', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: new URLSearchParams({ offre: 'communes', adresse: `a${i}@b.fr` }) }) })).status;
	for (let i = 0; i < INSCRIPTIONS_PAR_VISITEUR; i++) assert.equal(await inscrire(i, '93.184.216.34'), 200);
	assert.equal(await inscrire('trop', '93.184.216.34'), 429);
	assert.equal(await inscrire('autre', '93.184.216.35'), 200);
});

test('la taille admise d une requete', async () => {
	const env = { DEPOTS: baseDeTest() };
	const demande = (corps, bourre) => new Request('https://temoinpublic.fr/', { method: 'POST', headers: { 'cf-connecting-ip': '93.184.216.34' }, body: `${JSON.stringify(corps)}${bourre ? ' '.repeat(CORPS_MAX) : ''}` });
	const depot = { sha256: H };
	assert.equal((await apiDepots({ env, request: demande(depot, true) })).status, 400);
	assert.equal((await apiDepots({ env, request: demande(depot, false) })).status, 201);
	assert.equal((await apiFlux({ env, request: demande({ url: 'https://x.fr/' }, true) })).status, 400);
	const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
	assert.equal((await mcp({ env, request: demande(ping, true) })).status, 400);
	assert.equal((await mcp({ env, request: demande(ping, false) })).status, 200);
	assert.equal((await mcp({ env, request: new Request('https://temoinpublic.fr/mcp', { method: 'POST' }) })).status, 400);
	assert.equal((await mcp({ env, request: demande(null, false) })).status, 200, 'un JSON null est une requete invalide, pas un corps illisible');
});

test('une signature illisible est refusee', async () => {
	const db = baseDeTest();
	const x5c = [Buffer.from('3003020101', 'hex').toString('base64')];
	const mauvaises = ['MAA=', `${Buffer.from(JSON.stringify({ alg: 'ES256', x5c })).toString('base64url')}.A.A`, CMS_AU_CERTIFICAT_VIDE];
	for (const signature of mauvaises) {
		assert.equal((await verifierSignatureDuDeposant(signature, H, LE_12.toISOString())).ok, false);
		assert.equal((await deposer({ db, corps: { sha256: H, signature }, adresse: '93.184.216.34', maintenant: LE_12 })).statut, 400);
	}
	assert.equal(db.sqlite.prepare('SELECT n FROM compte').get().n, mauvaises.length);
});

const der = (etiquette, ...contenus) => {
	const contenu = Buffer.concat(contenus);
	return Buffer.concat([Buffer.from([etiquette, contenu.length]), contenu]);
};
const oid = (hex) => der(0x06, Buffer.from(hex, 'hex'));
const VIDE = der(0x30);
const SHA256 = der(0x30, oid('608648016503040201'));
const CMS_AU_CERTIFICAT_VIDE = (() => {
	const signataire = der(0x30, der(0x02, Buffer.from([1])), VIDE, SHA256, der(0xa0), SHA256, der(0x04));
	const signedData = der(0x30, der(0x02, Buffer.from([1])), der(0x31), der(0x30, oid('2a864886f70d010701')), der(0xa0, VIDE), der(0x31, signataire));
	const cms = der(0x30, oid('2a864886f70d010702'), der(0xa0, signedData));
	return Buffer.concat([cms, Buffer.alloc((3 - (cms.length % 3)) % 3)]).toString('base64');
})();

test('la section des actes entre telle quelle dans la page', () => {
	const objet = "tarifs $` $& $' $$";
	assert.equal(avecLesActes(`avant ${MARQUE_DES_ACTES} apres`, objet), `avant ${objet} apres`);
});

test('les en-tetes des deux formes d une version Memento', () => {
	const versions = creerLesVersions([{ nom: 's', url: 'https://x.fr/s' }]);
	versions.ajouter({ id: '20261001T040000Z', racine: 'r', feuilles: [{ cle: 's', sha256: H }] });
	for (const accept of ['text/html', 'application/json']) {
		const { entetes } = reponse(versions.index(), 'https://temoinpublic.fr/memento/20261001T040000Z/https://x.fr/s', { accept });
		assert.deepEqual([entetes['cache-control'], entetes.vary], ['private, max-age=3600', 'accept'], accept);
	}
});
