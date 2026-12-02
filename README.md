# Morse Flash Reader

Point a phone camera at a flashing light and read the Morse code it sends.

## Phone app (iPhone & Android)

The app lives in [`docs/`](docs/) and is a Progressive Web App served by GitHub Pages
(Settings → Pages → branch `main`, folder `/docs`). Open the Pages URL, then:

- **iPhone (Safari):** Share → **Add to Home Screen**
- **Android (Chrome):** tap **Install** in the banner, or ⋮ → **Install app**

It then runs full-screen from its own icon and works offline. Camera access needs HTTPS,
which GitHub Pages provides.

### Using it

1. Tap **Start camera** and aim the rear camera at the light.
2. Tracking modes:
   - **Auto** – finds the spot whose brightness changes the most (ignores steady lamps).
   - **Tap to lock** – tap the light on screen.
   - **Brightest** – follows the brightest pixels; good for handheld use at night.
3. Text appears as it is decoded; speed (WPM) is detected automatically.
4. **Send a test message** flashes the screen in Morse so you can test with a second phone.
5. **Settings › Sync across devices**: enter your settings hub token once on each device and
   your tracking mode, speed, contrast, blip filter and test message follow you everywhere.
   Settings are saved under the app name `morse-flash-reader` in the [settings hub](settings-hub/README.md).
   To add the same sync to another app, follow [settings-hub/public/IMPLEMENTING.md](settings-hub/public/IMPLEMENTING.md).

### Development

```sh
python3 -m http.server -d docs 8000   # then open http://localhost:8000
node --test docs/test/*.test.mjs      # decoder unit tests
```

When you change files in `docs/`, bump `VERSION` in `docs/sw.js` so installed apps update.
Icons are in `docs/icons/` (192, 512, maskable 512, 180 apple-touch, 32 favicon).

## Desktop tool (Python)

`morse_flash/` decodes recorded video files or a webcam with the same algorithm.

```sh
pip install -e .
morse-flash decode clip.mp4 -v        # decode a video file
morse-flash decode 0                  # live from webcam 0
morse-flash synth "SOS" test.mp4      # make a test video
```

## How it works

1. Measure the light's brightness in each frame.
2. Pick an ON/OFF threshold automatically (midpoint of the two brightness clusters) with hysteresis.
3. Turn ON/OFF runs into durations, estimate the dot length by clustering flash lengths,
   classify dots/dashes and letter/word gaps (1 / 3 / 7 units), and decode.

### Publishing a web app update

GitHub Pages serves the installed app under `/Morse_code_flash_detector/docs/`.
Generate and verify a release after changing its shell, scripts, worker, or icons:

```sh
python3 tools/release.py 1.0.1 --notes "Describe the changes"
python3 tools/release.py --check
node --test docs/test/*.mjs
```

Commit the generated release files and changed assets together. For rollback,
restore the intended working source in a reviewed branch and generate a new
release from that source. Keep older caches while a client might still need them.

The first update from the old worker activates after all existing Morse Reader
windows close. Subsequent releases can be deferred or accepted from the App
updates section. Stop the camera or flasher and copy any decoded output you
want to keep before clearing it and applying an update. Saved settings carry
over through the existing app storage.
