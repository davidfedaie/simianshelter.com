# simianshelter.com

The Simian Shelter Games landing page. Plain static HTML, CSS and JS with no build step, served by GitHub Pages behind Cloudflare.

- `index.html`, `style.css`: the page.
- `vessels.js`: the monkey and wordmark as glass vessels with liquid sloshing inside (WebGL). Without WebGL the plain drawings show; under reduced motion it paints one still frame.
- `assets/`: monkey and wordmark (black on transparent), their vessel textures, the silhouette icons and the share card. `favicon.ico` sits at the site root. Rebuild with `python tools/make_assets.py <Thornbound>/ArtSource/ui/UI-STUDIO-LOGO-01`.
- `CNAME`: the custom domain for GitHub Pages.

Preview locally: `python -m http.server 8080`, then open http://localhost:8080.

Monkey drawn by Nick Cathell. Lettering by David Fedaie.
