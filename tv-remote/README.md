# TV Remote

Live at https://marktheartist-tv-remote.static.hf.space (TV: `/tv.html`, phone: `/remote.html`). Source of truth is this folder; the Hugging Face Space `MarkTheArtist/tv-remote` holds a copy.

Send web pages from your phone to your TV's browser.

- `tv.html` – open on the TV and set it as the browser's homepage. It shows a clock and a pairing code, with no other interface.
- `remote.html` – open on your phone (add it to your home screen). Pair it once with the TV's code, save URLs, and tap one to open it on the TV.

These are static files that you can host anywhere (Netlify, GitHub Pages and so on). Messages go through [ntfy.sh](https://ntfy.sh) on a random 12-character topic, so there's no server to run. Anyone who knows the code could send pages to the TV, so keep the code private. To get a new code, open `tv.html` without `?ch=`, after clearing the site data.

Modes:
- **Normal** (default): the TV browser goes to the page. Any site works. Press Home on the TV to come back to the receiver.
- **Controllable**: the page opens inside the receiver, so "Close page" and "Reload" keep working from the phone. Sites that block embedding, such as Netflix and many logins, won't load in this mode. YouTube `/embed/` links work.
