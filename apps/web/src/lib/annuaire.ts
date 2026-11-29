// Les bornes et les adresses de l'annuaire (étape 26, ADR 0060), lues par le serveur, par la page et
// par sa page d'erreur : une seule fois écrites.

import type { Langue } from './i18n.js';

/** Vingt organisations par page. */
export const PAR_PAGE = 20;
/** Cent pages au plus : au-delà, il faut préciser la recherche. */
export const PAGES_AU_PLUS = 100;
/** Soixante signes au plus : un nom d'organisation, ou une localité, y tient largement. */
export const SIGNES_AU_PLUS = 60;

/**
 * L'adresse de l'annuaire dans une langue : `/annuaire` en français, `/annuaire/<langue>` dans les
 * autres, avec la recherche et la page quand elles comptent.
 */
export function adresseDeLAnnuaire(langue: Langue, demande: { q?: string; page?: number } = {}) {
	const chemin = langue === 'fr' ? '/annuaire' : `/annuaire/${langue}`;
	const parametres = new URLSearchParams();
	if (demande.q) parametres.set('q', demande.q);
	if (demande.page && demande.page > 1) parametres.set('page', String(demande.page));
	const requete = parametres.toString();
	return requete === '' ? chemin : `${chemin}?${requete}`;
}
