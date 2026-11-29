<script lang="ts">
	// La page d'erreur de l'annuaire (docs/maquettes/public-annuaire.md) : une recherche refusée, en
	// `400`, dit pourquoi dans la langue de l'adresse et rend le formulaire, vide ; toute autre erreur
	// dit son code, comme celle des pages d'une organisation. Aucun script : elle vit sous le
	// `csr = false` de `+layout.ts`.
	import { page } from '$app/state';
	import { adresseDeLAnnuaire, PAGES_AU_PLUS, SIGNES_AU_PLUS } from '#lib/annuaire.js';
	import { direction, t } from '#lib/i18n.js';
	import { directoryTexts } from '#lib/i18n/directory.js';

	const langue = $derived(page.error?.langue ?? 'fr');
	const text = $derived(directoryTexts[langue]);
	const mots = $derived(t(langue));
	const refus = $derived(page.error?.annuaire);
	const titre = $derived(
		refus ? text.title : page.status === 404 ? mots.notFound : String(page.status)
	);
</script>

<svelte:head>
	<title>{titre}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main dir={direction(langue)} lang={langue}>
	<h1>{titre}</h1>
	{#if refus}
		<p role="alert">
			{refus === 'query_too_long'
				? text.tooLong(SIGNES_AU_PLUS)
				: text.pageOutOfRange(PAGES_AU_PLUS)}
		</p>
		<form
			method="get"
			role="search"
			aria-label={text.searchLandmark}
			action={adresseDeLAnnuaire(langue)}
		>
			<label for="q">{text.searchLabel}</label>
			<input id="q" name="q" type="search" maxlength={SIGNES_AU_PLUS} autocomplete="off" />
			<button type="submit">{text.searchSubmit}</button>
		</form>
	{:else if page.status === 404}
		<p>{mots.notFoundHint}</p>
	{/if}
</main>

<style>
	main {
		max-width: 40rem;
		margin: 0 auto;
		padding: 1rem;
		font-family: system-ui, sans-serif;
		line-height: 1.5;
	}
	form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	label {
		font-weight: 600;
		flex-basis: 100%;
	}
	input,
	button {
		min-height: 44px;
		font: inherit;
		padding: 0 0.6rem;
	}
</style>
