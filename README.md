# Gesture To Melody

This is a browser-based gesture-to-melody system that generates original ambient phrases from mouse motion.

## What it does

- Captures motion automatically in the playfield
- Analyzes the gesture's center, vertical position, speed, and direction
- Turns that motion into a short sparse melody with a warm supporting pad
- Uses the local `reference.mp3` only as a mood reference, not as playback audio

## Interaction model

- Click `Start Audio`
- Move through the field to trace a gesture
- Pause briefly or leave the field to hear a generated phrase

Mapping:

- Left/right gesture center shifts the tonal center
- Higher gestures brighten the tone and lift the phrase
- Faster gestures tighten the rhythm slightly
- Upward or rightward gestures favor a more open melodic contour

## Run

Open `index.html` in a browser or start a local server:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.
