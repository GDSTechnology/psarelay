// @ts-check
import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
	site: 'https://docs.psarelay.app',
	// Served at the root of docs.psarelay.app (custom domain; public/CNAME).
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
