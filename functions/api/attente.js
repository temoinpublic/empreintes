// POST /api/attente : le formulaire de la liste d'attente d'une offre (D-200), envoye sans script.
// Rend une page : l'adresse est notee, ou la raison du refus. Un robot recoit la meme page qu'une personne.
import { INSCRIPTIONS_PAR_VISITEUR, inscrire, lireInscription, offreConnue } from '../../src/attente.mjs';
import { lireFormulaire } from '../../src/corps.mjs';
import { pageAttente } from '../../src/pages.mjs';
import { prendreUnEssai } from '../../src/service.mjs';

const HTML = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
const STATUTS = { inscrit: 200, adresse: 400, offre: 400, plafond: 429 };

async function noter(request, db, lue) {
	if (!(await prendreUnEssai(db, { usage: 'attente', adresse: request.headers.get('cf-connecting-ip'), max: INSCRIPTIONS_PAR_VISITEUR }))) return 'plafond';
	return inscrire(db, lue, new Date().toISOString().slice(0, 10));
}

export async function onRequestPost({ request, env }) {
	const champs = Object.fromEntries(await lireFormulaire(request));
	const lue = lireInscription(champs);
	const issue = lue.robot ? 'inscrit' : (lue.refus ?? (await noter(request, env.DEPOTS, lue)));
	// La page de reponse renvoie a l'offre du formulaire ; une offre inconnue renvoie a la premiere.
	return new Response(pageAttente(issue, offreConnue(champs.offre) ?? undefined), { status: STATUTS[issue], headers: HTML });
}
