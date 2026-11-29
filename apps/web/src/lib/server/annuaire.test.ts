// Les bornes de la recherche de l'annuaire, et l'échappement de ses jokers (ADR 0060). Sans base :
// `lireRecherche` et `motifDe` sont des fonctions pures, et ce sont elles que la page et l'API
// appellent avant toute lecture.

import { describe, expect, it } from 'vitest';
import { PAGES_AU_PLUS, SIGNES_AU_PLUS } from '#lib/annuaire.js';
import { lireRecherche, motifDe } from './annuaire.js';

const lue = (requete: string) => lireRecherche(new URLSearchParams(requete));

describe('la recherche de l’annuaire', () => {
	it('reads nothing as the whole directory, on the first page', () => {
		expect(lue('')).toEqual({ q: '', page: 1 });
	});

	it('trims the search and joins its blanks', () => {
		expect(lue(`q=${encodeURIComponent('  Belle \t  Étoile ')}`)).toEqual({
			q: 'Belle Étoile',
			page: 1
		});
	});

	it('normalises the search, so that an accent typed in two ways is the same letter', () => {
		const decomposee = `Ze${String.fromCharCode(0x301)}nith`;
		expect(lue(`q=${encodeURIComponent(decomposee)}`)).toEqual({ q: 'Zénith', page: 1 });
	});

	it('takes sixty characters, and refuses sixty-one', () => {
		expect(lue(`q=${'é'.repeat(SIGNES_AU_PLUS)}`)).toEqual({
			q: 'é'.repeat(SIGNES_AU_PLUS),
			page: 1
		});
		expect(lue(`q=${'é'.repeat(SIGNES_AU_PLUS + 1)}`)).toEqual({ refus: 'query_too_long', q: '' });
	});

	it('counts characters, not code units: sixty emoji still pass', () => {
		expect(lue(`q=${encodeURIComponent('🕌'.repeat(SIGNES_AU_PLUS))}`)).toMatchObject({ page: 1 });
	});

	it('ignores an unreadable page, and refuses a page beyond the hundredth', () => {
		for (const illisible of ['abc', '-2', '1.5', '0', '', '1e3']) {
			expect(lue(`page=${illisible}`), illisible).toEqual({ q: '', page: 1 });
		}
		expect(lue(`page=${PAGES_AU_PLUS}`)).toEqual({ q: '', page: PAGES_AU_PLUS });
		expect(lue(`q=x&page=${PAGES_AU_PLUS + 1}`)).toEqual({ refus: 'page_out_of_range', q: 'x' });
		expect(lue('page=99999999999999999999')).toEqual({ q: '', page: 1 });
	});
});

describe('le motif de la recherche', () => {
	it('looks for the search anywhere in the text', () => {
		expect(motifDe('Bienne')).toBe('%Bienne%');
	});

	it('escapes the LIKE wildcards and its own escape character', () => {
		expect(motifDe('100%')).toBe('%100!%%');
		expect(motifDe('a_b')).toBe('%a!_b%');
		expect(motifDe('Oui!')).toBe('%Oui!!%');
	});

	it('leaves a backslash as a letter: it is not the escape character', () => {
		expect(motifDe('a\\b')).toBe('%a\\b%');
	});
});
