// Le fait qui ouvre l'index et le plan a une page de commune.

/** Le nombre d'actes dates sous lequel une page de commune n'est qu'un releve mince. */
export const ACTES_POUR_INDEXER = 20;

/**
 * Vrai quand une commune porte au moins `ACTES_POUR_INDEXER` actes dates sur au moins deux jours :
 * une seule lecture de son site, ou quelques actes, ne sont qu'un releve. Sinon la page reste
 * servie et liee, `noindex,follow`, hors du plan.
 */
export const communeAIndexer = ({ actes, premier, jour }) => actes >= ACTES_POUR_INDEXER && Boolean(premier && jour && premier !== jour);
