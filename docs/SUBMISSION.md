# Submission checklist (nothing below has been done yet — manual steps for the builder)

- [ ] Review repo for secrets: `git log -p | grep -i -E "api[_-]?key|secret"`; `data/` and `.env` are gitignored.
- [ ] Create the public GitHub repo and push `main` (history is clean, conventional commits).
- [ ] Record the demo video per `docs/DEMO_SCRIPT.md` (verify the quoted stats against `/api/provenance` first).
- [ ] Register on DoraHacks with the email of your CoinMarketCap account.
- [ ] Submit BUIDL: repo link, video link, tracks (Data and Visualisation primary; AI Agents and Automation secondary), the endpoint list from the README, and evidence of a real API call (e.g. `curl localhost:3000/api/provenance` output / the provenance tab screenshot).
- [ ] Post on X with `#BuildwithCMC`, the DoraHacks link and the demo video link.
- [ ] Deadline: 2026-12-09 19:00 UTC-5 (CMC page says 23:59 UTC; Eventbrite says Dec 10 — use the earliest).
- [ ] Round 2 page lists four tracks (incl. Markets and Trading Tools); confirm the track names on DoraHacks.
