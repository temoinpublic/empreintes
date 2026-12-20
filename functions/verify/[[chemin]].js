// GET /verify, /verify/<sha256>, /verify/files/<nom> : la verification sous changedon.com (D-433).
import { servirVerify, SourceIndisponible } from '../../src/verify.mjs';
import { lignesDeLEmpreinte } from '../../src/service.mjs';

export async function onRequestGet({ request, env }) {
	const lireFichier = (chemin) => env.ASSETS.fetch(new URL(chemin, request.url));
	const lireJson = async (chemin) => {
		const r = await lireFichier(chemin);
		if (r.status === 404) return null;
		if (!r.ok) throw new SourceIndisponible(`${chemin} : ${r.status}`);
		return r.json();
	};
	const lignesDeposees = (empreinte) => (env.DEPOTS ? lignesDeLEmpreinte({ db: env.DEPOTS, empreinte }) : null);
	const r = await servirVerify(request, { lireJson, lireFichier, lignesDeposees });
	return r ?? env.ASSETS.fetch(new URL('/404', request.url)).then((p) => new Response(p.body, { status: 404, headers: p.headers }));
}

// HEAD suit GET : sans ce nom, le routeur de Pages rend un 404 a qui verifie un lien.
export { onRequestGet as onRequestHead };
