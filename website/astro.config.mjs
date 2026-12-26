// @ts-check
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
			sidebar: [
				{
					label: 'Getting Started',
					items: [
						{ label: 'Introduction', slug: 'getting-started/introduction' },
						{ label: 'Installation', slug: 'getting-started/installation' },
						{ label: 'Autotask permissions', slug: 'getting-started/autotask-permissions' },
						{ label: 'Configuration', slug: 'getting-started/configuration' },
						{ label: 'Self-hosted or hosted', slug: 'getting-started/hosting' },
					],
				},
				{
					label: 'Guides',
					items: [
						{ label: 'Connect your AI', slug: 'guides/connect' },
						{ label: 'Integration API', slug: 'guides/integration-api' },
						{ label: 'Safety model', slug: 'guides/safety' },
						{ label: 'Customer notifications', slug: 'guides/notifications' },
						{ label: 'Parts on tickets', slug: 'guides/parts-on-tickets' },
						{ label: 'Purchasing backlog & fulfillment', slug: 'guides/fulfillment' },
						{ label: 'Postgres mirror', slug: 'guides/mirror' },
						{ label: 'Admin console', slug: 'guides/console' },
						{ label: 'Merges & bulk cleanup', slug: 'guides/bulk-cleanup' },
						{ label: 'Commerce', slug: 'guides/commerce' },
						{ label: 'Vendor billing', slug: 'guides/vendor-billing' },
						{ label: 'Throttling', slug: 'guides/throttling' },
						{ label: 'SLA credits', slug: 'guides/sla-credits' },
						{ label: 'Service changes', slug: 'guides/service-changes' },
						{ label: 'Staff activity', slug: 'guides/staff-activity' },
						{ label: 'Holidays', slug: 'guides/holidays' },
						{ label: 'Deletes', slug: 'guides/deletes' },
						{ label: 'Edits', slug: 'guides/edits' },
					],
				},
				{
					label: 'Prompt Examples',
					items: [
						{ label: 'Overview', slug: 'examples/overview' },
						{ label: 'Companies & Contacts', slug: 'examples/companies-contacts' },
						{ label: 'Tickets & Support', slug: 'examples/tickets' },
						{ label: 'Projects & Tasks', slug: 'examples/projects-tasks' },
						{ label: 'Time & Billing', slug: 'examples/time-billing' },
						{ label: 'Notes & Attachments', slug: 'examples/notes-attachments' },
					],
				},
				{
					label: 'Reference',
					items: [
						{ label: 'Tools', slug: 'reference/tools' },
						{ label: 'Resources', slug: 'reference/resources' },
						{ label: 'Transports', slug: 'reference/transports' },
					],
				},
			],
		}),
	],
});
