<script lang="ts">
	// L'annuaire (docs/maquettes/public-annuaire.md) : le choix gardé, la recherche, les
	// organisations, les pages, et le pied commun sans l'abonnement. Rien ne demande du JavaScript :
	// la recherche est un formulaire `GET`, garder et oublier sont deux formulaires `POST`.
	//
	// Les noms et les localités sont des saisies des organisations : du texte, isolé dans `<bdi>`,
	// pour qu'un nom en lettres latines ne retourne pas une ligne arabe, ni l'inverse.
	import { resolve } from '$app/paths';
	import { adresseDeLAnnuaire } from '#lib/annuaire.js';
	import { direction, LANGUES, type Langue } from '#lib/i18n.js';
	import { directoryTexts } from '#lib/i18n/directory.js';
	import ChoixDeLangue from '#lib/public/ChoixDeLangue.svelte';
	import Pied from '#lib/public/Pied.svelte';

	let { data, form } = $props();
	const text = $derived(directoryTexts[data.langue]);
	const dir = $derived(direction(data.langue));

	/** Cette page dans une autre langue : la recherche et la page suivent. */
	const versLangue = (autre: Langue) => adresseDeLAnnuaire(autre, { q: data.q, page: data.page });
	/** Une autre page des résultats, la recherche gardée. */
	const versPage = (page: number) => adresseDeLAnnuaire(data.langue, { q: data.q, page });
	/**
	 * L'adresse d'un geste : celle de la page, recherche comprise, pour que la page revienne telle
	 * qu'elle était, plus le nom de l'action.
	 */
	const geste = (nom: 'garder' | 'oublier') => {
		const adresse = versPage(data.page);
		return `${adresse}${adresse.includes('?') ? '&' : '?'}/${nom}`;
	};
	/** La page d'une organisation, dans sa langue par défaut. */
	const pageDe = (slug: string) => resolve('/m/[slug]/[[langue=langue]]', { slug });
</script>

<svelte:head>
	<title>{text.title}</title>
	<meta name="description" content={text.description} />
	{#if !data.indexable}
		<meta name="robots" content="noindex" />
	{/if}
	<link rel="canonical" href={data.canonical} />
	{#each data.alternates as autre (autre.hreflang)}
		<link rel="alternate" hreflang={autre.hreflang} href={autre.href} />
	{/each}
</svelte:head>

<div {dir} lang={data.langue} class="page">
	<header>
		<h1>{text.title}</h1>
		<p>{text.intro}</p>
		<ChoixDeLangue
			action={resolve('/annuaire/langue')}
			langue={data.langue}
			langues={[...LANGUES]}
			lienLangue={versLangue}
		/>
	</header>

	<main>
		{#if form && 'garde' in form}
			<p class="annonce" role="status">{text.kept}</p>
		{:else if form && 'oublie' in form}
			<p class="annonce" role="status">{text.forgotten}</p>
		{:else if form && 'partie' in form}
			<p class="annonce" role="status">{text.gone}</p>
		{/if}

		{#if data.garde}
			<section class="garde" aria-labelledby="garde-titre">
				<h2 id="garde-titre">{text.keptTitle}</h2>
				<p>
					<a href={pageDe(data.garde.slug)}><bdi>{data.garde.name}</bdi></a>
					<span class="localite"><bdi>{data.garde.locality}</bdi></span>
				</p>
				<p class="note">{text.keptNote}</p>
				<form method="post" action={geste('oublier')}>
					<button type="submit">{text.forget}</button>
				</form>
			</section>
		{/if}

		<form
			class="recherche"
			method="get"
			role="search"
			aria-label={text.searchLandmark}
			action={adresseDeLAnnuaire(data.langue)}
		>
			<label for="q">{text.searchLabel}</label>
			<p class="aide" id="q-aide">{text.searchHint}</p>
			<div class="champ">
				<input
					id="q"
					name="q"
					type="search"
					maxlength={data.signesAuPlus}
					value={data.q}
					autocomplete="off"
					aria-describedby="q-aide"
				/>
				<button type="submit">{text.searchSubmit}</button>
			</div>
		</form>

		<section aria-labelledby="resultats-titre">
			<h2 id="resultats-titre">{data.q ? text.resultsTitle(data.q) : text.allTitle}</h2>
			{#if data.total === 0}
				{#if data.q}
					<p>{text.noMatch(data.q)}</p>
					<p>{text.noMatchHint}</p>
				{:else}
					<p>{text.empty}</p>
				{/if}
			{:else}
				<p class="nombre">{text.count(data.total)}</p>
				{#if data.organisations.length === 0}
					<p>{text.pastEnd}</p>
					<p><a href={versPage(1)}>{text.firstPage}</a></p>
				{:else}
					<ul class="organisations">
						{#each data.organisations as organisation (organisation.slug)}
							<li>
								<a href={pageDe(organisation.slug)}><bdi>{organisation.name}</bdi></a>
								<span class="localite"><bdi>{organisation.locality}</bdi></span>
								<form method="post" action={geste('garder')}>
									<input type="hidden" name="slug" value={organisation.slug} />
									<button type="submit" aria-label={text.keepLabel(organisation.name)}
										>{text.keep}</button
									>
								</form>
							</li>
						{/each}
					</ul>
				{/if}
				{#if data.pages > 1}
					<nav class="pages" aria-label={text.pagesLabel}>
						{#if data.page > 1}
							<a href={versPage(Math.min(data.page - 1, data.pages))}>{text.previous}</a>
						{/if}
						{#if data.page <= data.pages}
							<span aria-current="page">{text.pageOf(data.page, data.pages)}</span>
						{/if}
						{#if data.page < data.pages}
							<a href={versPage(data.page + 1)}>{text.next}</a>
						{/if}
					</nav>
				{/if}
			{/if}
		</section>
	</main>

	<Pied langue={data.langue} />
</div>

<style>
	.page {
		max-width: 40rem;
		margin: 0 auto;
		padding: 1rem;
		font-family: system-ui, sans-serif;
		line-height: 1.5;
		color: #1a1a1a;
	}
	header {
		border-bottom: 1px solid #ddd;
		padding-bottom: 0.5rem;
		margin-bottom: 1rem;
	}
	h1 {
		font-size: 1.4rem;
		margin: 0 0 0.5rem;
	}
	h2 {
		font-size: 1.1rem;
		margin: 1.5rem 0 0.5rem;
	}
	a {
		color: #0f5c55;
	}
	.annonce {
		border-inline-start: 4px solid #0f5c55;
		background: #eef6f5;
		padding: 0.5rem 0.75rem;
	}
	.garde {
		border: 1px solid #c8ced4;
		border-radius: 0.375rem;
		padding: 0 0.75rem 0.75rem;
	}
	.garde h2 {
		margin-top: 0.75rem;
	}
	.note,
	.aide,
	.localite,
	.nombre {
		color: #4a5560;
	}
	.aide {
		margin: 0 0 0.25rem;
		font-size: 0.95rem;
	}
	.recherche {
		margin-top: 1.5rem;
	}
	.recherche label {
		font-weight: 600;
	}
	.champ {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	input {
		flex: 1 1 14rem;
		min-height: 44px;
		font: inherit;
		padding: 0 0.6rem;
		border: 1px solid #6b7680;
		border-radius: 0.375rem;
	}
	/* Les boutons : 44 px au moins, la couleur des liens de la page, comme le choix de la langue. */
	button {
		min-height: 44px;
		font: inherit;
		padding: 0 0.6rem;
		border: 1px solid #c8ced4;
		border-radius: 0.375rem;
		background: #fff;
		color: #0f5c55;
		cursor: pointer;
	}
	.organisations {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	.organisations li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.75rem;
		padding: 0.5rem 0;
		border-bottom: 1px solid #eee;
	}
	.organisations a,
	.garde a,
	.pages a {
		min-height: 44px;
		display: inline-flex;
		align-items: center;
	}
	.organisations a {
		font-weight: 600;
	}
	.organisations form {
		margin-inline-start: auto;
	}
	.pages {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 1rem;
		margin-top: 1rem;
	}
</style>
