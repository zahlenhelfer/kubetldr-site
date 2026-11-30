# kubetldr-site

Source of [kubetldr.com](https://kubetldr.com): companion posts for the **kube tl;dr** YouTube Shorts.
Jekyll 4, a small custom theme in the series style (navy `#0B1F3A`, Kubernetes blue `#326CE5`,
Inter + JetBrains Mono), built and deployed by GitHub Actions to GitHub Pages.

Labs for the posts live in [`kubetldr-labs`](https://github.com/zahlenhelfer/kubetldr-labs).

## Local preview

```bash
bundle install
bundle exec jekyll serve --drafts --livereload   # http://localhost:4000
```

## Writing an episode post

Copy `_drafts/example-episode.md` to `_posts/YYYY-MM-DD-slug.md`. Front matter:

| Key | Purpose |
|---|---|
| `title`, `description` | Page title and card/SEO description |
| `episode` | Chip text, e.g. `EP 03` or `XMAS26 2/5` |
| `command` | Episode name from the end card (mono, light blue) |
| `youtube_id` | Short ID (the part after `/shorts/`), rendered as a click-to-load embed |
| `image` | Optional local 16:9 thumbnail in `assets/img/episodes/`, also the OG image |
| `lab` | Folder in `kubetldr-labs`, rendered as a "Try it yourself" box |
| `tags` | List of tags |

**Scheduling:** `future: false` — a post dated in the future is not built. Set the release time in
front matter (`date: 2026-12-06 09:00:00 +0100`); the daily scheduled build at 08:07 UTC publishes it.
GitHub disables scheduled workflows in public repos after 60 days without repository activity —
re-enable it under *Actions* if the site goes quiet for a while.

**Build guards:** `liquid.error_mode: strict`, `strict_filters` and `strict_front_matter` make broken
Liquid or YAML fail the build (and the PR check) instead of rendering a broken page. A `post_url`
to an unpublished or future post also fails the build — publish in order.

## Privacy and security choices

- Fonts are self-hosted (SIL OFL, licences in `assets/fonts/`). No third-party requests on page load.
- YouTube: `youtube-nocookie.com`, loaded only after a click (`assets/js/yt-consent.js`). Posters
  must be local images — a YouTube thumbnail URL would contact Google before consent.
- CSP as a `<meta>` tag (GitHub Pages cannot set headers): `'self'` only, plus `frame-src` for
  youtube-nocookie. No inline scripts or styles — keep it that way or the CSP breaks them.
- Actions are pinned to commit SHAs; Dependabot (`.github/dependabot.yml`) proposes updates weekly.
- `imprint.md` and `privacy.md` are templates with TODOs — fill in and review before going live.

## Runbook: custom domain kubetldr.com

Order matters: verify first, then DNS, then the repo setting.

1. **Verify the domain for the account** (prevents takeover by other GitHub users):
   GitHub → *Settings* (account) → *Pages* → *Add a domain* → `kubetldr.com`. Create the TXT record
   it shows, then click *Verify*. Keep the record permanently.

   | Type | Host | Value |
   |---|---|---|
   | TXT | `_github-pages-challenge-zahlenhelfer` | code from GitHub |

   ```bash
   dig _github-pages-challenge-zahlenhelfer.kubetldr.com +short TXT
   ```

2. **DNS at the registrar.** Delete parking/forwarding records on `@` and `www` first. No `*` wildcard.

   | Type | Host | Value |
   |---|---|---|
   | A | `@` | `185.199.108.153` |
   | A | `@` | `185.199.109.153` |
   | A | `@` | `185.199.110.153` |
   | A | `@` | `185.199.111.153` |
   | AAAA | `@` | `2606:50c0:8000::153` |
   | AAAA | `@` | `2606:50c0:8001::153` |
   | AAAA | `@` | `2606:50c0:8002::153` |
   | AAAA | `@` | `2606:50c0:8003::153` |
   | CNAME | `www` | `zahlenhelfer.github.io.` |

   ```bash
   dig kubetldr.com +noall +answer A
   dig kubetldr.com +noall +answer AAAA
   dig www.kubetldr.com +noall +answer CNAME
   ```

3. **Repository:** *Settings → Pages → Source: GitHub Actions*. Push to `main`, wait for the first
   deploy (site is at `https://zahlenhelfer.github.io/kubetldr-site/`). Then enter `kubetldr.com` as
   *Custom domain* and re-run the workflow, so `actions/configure-pages` returns an empty base path.
   No `CNAME` file is needed — it is ignored for Actions deployments.

4. **HTTPS:** once the certificate is issued, enable *Enforce HTTPS*. `www.kubetldr.com` redirects
   to the apex automatically.

Source: [GitHub Docs — Managing a custom domain for your GitHub Pages site](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site),
[Verifying your custom domain](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages).
