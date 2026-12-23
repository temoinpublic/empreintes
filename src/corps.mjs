// Le corps d'une requete publique, lu dans sa borne.

import { lireBorne } from './temoin.mjs';

/** La plus longue demande admise (une signature et sa chaine) y tient largement. */
export const CORPS_MAX = 128 * 1024;

const lireOctets = async (request) => (request.body ? lireBorne(request.body.getReader(), { debut: Date.now(), octetsMax: CORPS_MAX }) : new Uint8Array(0));

/** Le JSON d'une requete ; `undefined` quand il ne se lit pas ou passe la borne. */
export async function lireJson(request) {
	try {
		return JSON.parse(new TextDecoder().decode(await lireOctets(request)));
	} catch {
		return undefined;
	}
}

/** Le formulaire d'une requete ; vide quand il ne se lit pas ou passe la borne. */
export async function lireFormulaire(request) {
	try {
		return await new Response(await lireOctets(request), { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
	} catch {
		return new FormData();
	}
}
