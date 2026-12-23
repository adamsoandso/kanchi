# Kanchi

An offline trip companion for phone and laptop. Plain HTML, CSS and JavaScript with no build step, no trackers and no accounts.

- **Prep mode:** sale dates and booking deadlines with countdowns, flight routes with a price log, a hotel shortlist, tickets.
- **Trip mode:** today's plan with taxi cards, saved places, nearby searches in Japanese, phrases to show staff.

Your trip data is not in this repository. Each device keeps its own copy and syncs it to a separate private repository through a GitHub token you enter in Setup.

Themes: Day, Night and Console, picked in Setup. Console lives in its own `console.css` and `console.js`; if those are missing, the other two are unaffected.

Fonts: DotGothic16, Press Start 2P, Barlow, Barlow Condensed, Share Tech Mono and Shippori Mincho B1 (cut down to the characters used), all under the SIL Open Font License.

Releasing: bump `V` in `sw.js` and the matching `?v=` numbers on `styles.css`, `console.css`, `console.js` and `app.js` in `index.html`. Each release is cached as one set.
