# Kanchi

An offline trip companion for phone and laptop. Plain HTML, CSS and JavaScript with no build step, no trackers and no accounts.

- **Prep mode:** sale dates and booking deadlines with countdowns, flight routes with a price log, a hotel shortlist, tickets.
- **Trip mode:** today's plan with taxi cards, saved places, nearby searches in Japanese, phrases to show staff.

Your trip data is not in this repository. Each device keeps its own copy and syncs it to a separate private repository through a GitHub token you enter in Setup.

Fonts: DotGothic16 and Press Start 2P, both under the SIL Open Font License.

Releasing: bump `V` in `sw.js` and the matching `?v=` numbers on `styles.css` and `app.js` in `index.html`. Each release is cached as one set.
