// @ts-check
import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
	site: 'https://docs.psarelay.app',
	// Served at the root of docs.psarelay.app (custom domain; public/CNAME).
	// Vite 8 targets esnext and rewrites @media (min-width/max-width) into range
	// syntax like (width>=50rem), which Safari before 16.4 ignores. Keep Vite 6's
	// default CSS target so the classic form is emitted.
	vite: { build: { cssTarget: ['chrome87', 'edge88', 'firefox78', 'safari14'] } },
	integrations: [
		starlight({
			title: 'PSArelay',
			description: 'PSArelay — your Autotask, relayed to AI and automation. Free to self-host; hosted plans at psarelay.com.',
			logo: { src: './public/favicon.svg', replacesTitle: false },
			editLink: { baseUrl: 'https://github.com/GDSTechnology/psarelay/edit/main/website/' },
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/GDSTechnology/psarelay' }],
			// Shared with the help inside the console (src/admin/help.ts).
			sidebar: JSON.parse(readFileSync(new URL('./sidebar.json', import.meta.url), 'utf8')),
		}),
	],
});
