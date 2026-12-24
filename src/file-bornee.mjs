/**
 * Une file qui laisse passer au plus `places` travaux a la fois, dans l'ordre
 * d'arrivee : `file(travail)` rend ce que rend `travail`. Une place rendue passe
 * directement au suivant, jamais a un nouveau venu. `attendre` est prevenu
 * quand un travail doit attendre.
 */
export function fileBornee(places, attendre = () => {}) {
	let libres = places;
	const enAttente = [];
	return async (travail) => {
		if (libres > 0) libres--;
		else {
			attendre();
			await new Promise((r) => enAttente.push(r));
		}
		try {
			return await travail();
		} finally {
			const suivant = enAttente.shift();
			if (suivant) suivant();
			else libres++;
		}
	};
}
