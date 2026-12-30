// Le fait qui ouvre l'index et le plan a une page de commune.

/**
 * Le nombre d'objets d'actes DISTINCTS sous lequel une page de commune n'est qu'un releve mince.
 * Un libelle repete (« Procès-verbal ») ne compte qu'une fois. Le compte est un cumul que la glane
 * fait monter chaque nuit : a 20 actes, 3 010 communes passaient le 2026-12-01 et 4 850 le 29 ;
 * a 100 objets distincts, 239 puis 608.
 */
export const OBJETS_POUR_INDEXER = 100;

/**
 * Vrai quand une commune porte au moins `OBJETS_POUR_INDEXER` objets distincts, dates sur au moins
 * deux jours. Sinon la page reste servie et liee, `noindex,follow`, hors du plan.
 */
export const communeAIndexer = ({ objets, premier, jour }) => objets >= OBJETS_POUR_INDEXER && Boolean(premier && jour && premier !== jour);
