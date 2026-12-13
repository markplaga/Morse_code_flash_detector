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

## Piston Bout (robot boxing game)

[`docs/bout/`](docs/bout/) is a separate 3D tabletop robot-boxing game (three.js + MediaPipe hand tracking).
Once `main` is published it is at `https://markplaga.github.io/Morse_code_flash_detector/bout/`.

- Each hand is a controller handle. Thumb **up** = guard, thumb swung to **horizontal** = throw that fist.
  Moving the hands sways the robot (side to side, and forward/back by pushing toward the camera or raising the hands).
- Modes: vs CPU, two players on one keyboard, and **remote opponent**: host gets a 6-digit code/link and the
  opponent joins from their own device and camera. Messages go through the Boxsmith relay
  (`wss://marktheartist-boxsmith-relay.hf.space/ws`, override with `?relay=`), or a BroadcastChannel for two tabs.

### Robot models (Blender)

The robots (Rivet and Gauge) and the twin-handle controller are modelled in Blender by
[`blender/build_models.py`](blender/build_models.py), which saves `blender/*.blend` and exports
`docs/bout/models/*.glb` for the game. Edit the `.blend` files or the script, then rebuild:

```sh
blender --background --python blender/build_models.py            # or: pip install bpy && python blender/build_models.py
blender --background --python blender/build_models.py -- --preview blender/preview.png   # also renders a preview
```

Keep the named pivot empties (`lean`, `torso`, `neck`, `coil`, `head`, `shoulder_L/R`, `elbow_L/R`,
`glove_L/R`, `needle`, `porthole`, `handle_L/R`, `plunger_L/R`) with zero rotation: the game animates them.
If the models fail to load, the game falls back to its built-in shapes.
