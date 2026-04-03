const playfield = document.getElementById("playfield");
const gestureTrail = document.getElementById("gestureTrail");
const cursorOrb = document.getElementById("cursorOrb");
const cursorAura = document.getElementById("cursorAura");
const toggleButton = document.getElementById("toggleButton");
const statusText = document.getElementById("statusText");
const noteValue = document.getElementById("noteValue");
const timbreValue = document.getElementById("timbreValue");
const energyValue = document.getElementById("energyValue");

const noteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const ambientScale = [0, 2, 4, 7, 9, 11];

let audioContext;
let instrument;
let isAudioEnabled = false;
let isCapturing = false;
let activePhraseCount = 0;
let lastEventTime = 0;
let gesturePoints = [];
let gestureIdleTimer = null;
let activePhraseLayers = [];
let currentGestureSegments = [];
let pointerState = {
  x: 0.5,
  y: 0.5,
  speed: 0,
};

class AmbientGestureInstrument {
  constructor(context) {
    this.context = context;

    this.master = context.createGain();
    this.master.gain.value = 0.82;

    this.compressor = context.createDynamicsCompressor();
    this.compressor.threshold.value = -18;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 2;
    this.compressor.attack.value = 0.01;
    this.compressor.release.value = 0.25;

    this.dryGain = context.createGain();
    this.dryGain.gain.value = 0.84;

    this.wetGain = context.createGain();
    this.wetGain.gain.value = 0.1;

    this.delay = context.createDelay(2.5);
    this.delay.delayTime.value = 0.3;

    this.feedback = context.createGain();
    this.feedback.gain.value = 0.14;

    this.echoFilter = context.createBiquadFilter();
    this.echoFilter.type = "lowpass";
    this.echoFilter.frequency.value = 2200;

    this.padBus = context.createGain();
    this.padBus.gain.value = 0.18;

    this.master.connect(this.compressor);
    this.compressor.connect(this.dryGain);
    this.dryGain.connect(context.destination);

    this.compressor.connect(this.delay);
    this.delay.connect(this.echoFilter);
    this.echoFilter.connect(this.feedback);
    this.feedback.connect(this.delay);
    this.echoFilter.connect(this.wetGain);
    this.wetGain.connect(context.destination);

    this.padBus.connect(this.master);
  }

  createPhraseLayer(startTime, duration, layerIndex) {
    const phraseBus = this.context.createGain();
    const targetGain = layerIndex === 1 ? 0.92 : layerIndex === 2 ? 0.68 : 0.5;

    phraseBus.gain.setValueAtTime(0.0001, startTime);
    phraseBus.gain.linearRampToValueAtTime(targetGain, startTime + 0.05);
    phraseBus.gain.linearRampToValueAtTime(targetGain * 0.82, startTime + duration * 0.72);
    phraseBus.gain.linearRampToValueAtTime(0.0001, startTime + duration + 0.5);
    phraseBus.connect(this.master);

    return phraseBus;
  }

  duckPhraseLayer(layer, startTime) {
    const now = Math.max(this.context.currentTime, startTime);
    const currentValue = Math.max(layer.gain.value, 0.0001);
    layer.gain.cancelScheduledValues(now);
    layer.gain.setValueAtTime(currentValue, now);
    layer.gain.linearRampToValueAtTime(currentValue * 0.72, now + 0.18);
  }

  updateAmbience(state) {
    const now = this.context.currentTime;
    const brightness = 1 - clamp(state.y, 0, 1);
    const motion = clamp(state.speed, 0, 1);

    rampParam(this.delay.delayTime, 0.28 + brightness * 0.08, now, 0.18);
    rampParam(this.feedback.gain, 0.1 + brightness * 0.04, now, 0.18);
    rampParam(this.echoFilter.frequency, 1500 + brightness * 1700 + motion * 120, now, 0.18);
    rampParam(this.wetGain.gain, 0.07 + brightness * 0.05, now, 0.18);
    rampParam(this.dryGain.gain, 0.84 - motion * 0.05, now, 0.18);
    rampParam(this.padBus.gain, 0.12 + brightness * 0.12, now, 0.18);
  }

  playPad(chord, color, startTime, duration = 4.2, destination = this.padBus) {
    const brightness = 1 - clamp(color, 0, 1);

    for (const midi of chord) {
      const baseFrequency = midiToFrequency(midi);
      const osc = this.context.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = baseFrequency;

      const shimmer = this.context.createOscillator();
      shimmer.type = "sine";
      shimmer.frequency.value = baseFrequency * 2;

      const amp = this.context.createGain();
      amp.gain.setValueAtTime(0.0001, startTime);
      amp.gain.linearRampToValueAtTime(0.028 + brightness * 0.018, startTime + 0.7);
      amp.gain.linearRampToValueAtTime(0.018, startTime + duration * 0.66);
      amp.gain.linearRampToValueAtTime(0.0001, startTime + duration);

      const shimmerGain = this.context.createGain();
      shimmerGain.gain.value = 0.012 + brightness * 0.012;

      const lowpass = this.context.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = 850 + brightness * 1300;
      lowpass.Q.value = 0.18;

      osc.connect(lowpass);
      shimmer.connect(shimmerGain);
      shimmerGain.connect(lowpass);
      lowpass.connect(amp);
      amp.connect(destination);

      osc.start(startTime);
      shimmer.start(startTime);
      osc.stop(startTime + duration + 0.12);
      shimmer.stop(startTime + duration + 0.12);
    }
  }

  playNote(note, color, startTime, destination = this.master) {
    const brightness = 1 - clamp(color, 0, 1);
    const baseFrequency = midiToFrequency(note.midi);

    const fundamental = this.context.createOscillator();
    fundamental.type = "triangle";
    fundamental.frequency.value = baseFrequency;

    const overtone = this.context.createOscillator();
    overtone.type = "sine";
    overtone.frequency.value = baseFrequency * 2;

    const air = this.context.createOscillator();
    air.type = "sine";
    air.frequency.value = baseFrequency * 4.01;

    const amp = this.context.createGain();
    amp.gain.setValueAtTime(0.0001, startTime);
    amp.gain.linearRampToValueAtTime(0.12 + brightness * 0.05, startTime + 0.03);
    amp.gain.exponentialRampToValueAtTime(0.045, startTime + note.duration * 0.74);
    amp.gain.exponentialRampToValueAtTime(0.0001, startTime + note.duration + 0.3);

    const overtoneGain = this.context.createGain();
    overtoneGain.gain.value = 0.2 + brightness * 0.04;

    const airGain = this.context.createGain();
    airGain.gain.value = 0.028 + brightness * 0.025;

    const lowpass = this.context.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 1500 + brightness * 1800;
    lowpass.Q.value = 0.34;

    const panner = this.context.createStereoPanner();
    panner.pan.value = note.pan;

    fundamental.connect(lowpass);
    overtone.connect(overtoneGain);
    overtoneGain.connect(lowpass);
    air.connect(airGain);
    airGain.connect(lowpass);
    lowpass.connect(amp);
    amp.connect(panner);
    panner.connect(destination);

    fundamental.start(startTime);
    overtone.start(startTime);
    air.start(startTime);
    fundamental.stop(startTime + note.duration + 0.45);
    overtone.stop(startTime + note.duration + 0.45);
    air.stop(startTime + note.duration + 0.45);
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function midiToFrequency(midi) {
  return 440 * (2 ** ((midi - 69) / 12));
}

function rampParam(param, value, startTime, duration) {
  param.cancelScheduledValues(startTime);
  param.linearRampToValueAtTime(value, startTime + duration);
}

function midiToLabel(midi) {
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  const note = noteNames[((rounded % 12) + 12) % 12];
  return `${note}${octave}`;
}

function quantizeToScale(midi) {
  const octave = Math.floor(midi / 12);
  let best = octave * 12 + ambientScale[0];
  let smallestDistance = Infinity;

  for (let octaveOffset = -1; octaveOffset <= 1; octaveOffset += 1) {
    const base = (octave + octaveOffset) * 12;
    for (const degree of ambientScale) {
      const candidate = base + degree;
      const distance = Math.abs(candidate - midi);
      if (distance < smallestDistance) {
        smallestDistance = distance;
        best = candidate;
      }
    }
  }

  return clamp(best, 52, 76);
}

function describeTimbre(y, speed) {
  const brightness = 1 - y;
  if (speed > 0.45) {
    return "Restless";
  }
  if (brightness > 0.72) {
    return "Clear";
  }
  if (brightness > 0.42) {
    return "Warm";
  }
  return "Dusky";
}

function describeEnergy(speed) {
  if (activePhraseCount > 0) {
    return activePhraseCount > 1 ? "Layering" : "Playing";
  }
  if (!isAudioEnabled) {
    return "Waiting";
  }
  if (isCapturing) {
    return "Capturing";
  }
  if (speed > 0.22) {
    return "Ready";
  }
  return "Still";
}

function updateReadout() {
  const midi = quantizeToScale(57 + pointerState.x * 5 + (0.5 - pointerState.y) * 2);
  noteValue.textContent = midiToLabel(midi);
  timbreValue.textContent = describeTimbre(pointerState.y, pointerState.speed);
  energyValue.textContent = describeEnergy(pointerState.speed);
}

function updateCursorVisuals() {
  const rect = playfield.getBoundingClientRect();
  const left = pointerState.x * rect.width;
  const top = pointerState.y * rect.height;
  const auraScale = 0.94 + pointerState.speed * 0.22 + (isCapturing ? 0.16 : 0);
  const orbScale = isCapturing ? 1.08 + pointerState.speed * 0.08 : 1;

  cursorOrb.style.left = `${left}px`;
  cursorOrb.style.top = `${top}px`;
  cursorOrb.style.transform = `translate(-50%, -50%) scale(${orbScale})`;

  cursorAura.style.left = `${left}px`;
  cursorAura.style.top = `${top}px`;
  cursorAura.style.transform = `translate(-50%, -50%) scale(${auraScale})`;
  cursorAura.style.opacity = isCapturing ? "0.94" : "0.64";
}

function drawGestureTrail(points) {
  const rect = playfield.getBoundingClientRect();
  currentGestureSegments.forEach((segment) => {
    segment.remove();
  });
  currentGestureSegments = [];

  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const x1 = previous.x * rect.width;
    const y1 = previous.y * rect.height;
    const x2 = current.x * rect.width;
    const y2 = current.y * rect.height;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.sqrt(dx * dx + dy * dy);
    const angle = Math.atan2(dy, dx) * (180 / Math.PI);

    const segment = document.createElement("div");
    segment.className = "gesture-segment";
    segment.style.left = `${x1}px`;
    segment.style.top = `${y1}px`;
    segment.style.width = `${length}px`;
    segment.style.transform = `rotate(${angle}deg)`;
    segment.style.setProperty("--trail-opacity", `${0.25 + (index / points.length) * 0.65}`);
    segment.style.opacity = `${0.25 + (index / points.length) * 0.65}`;
    gestureTrail.appendChild(segment);
    currentGestureSegments.push(segment);
  }
}

function fadeGestureTrail() {
  const fadingSegments = [...currentGestureSegments];
  currentGestureSegments = [];

  fadingSegments.forEach((segment) => {
    segment.classList.add("is-fading");
    window.setTimeout(() => {
      segment.remove();
    }, 4200);
  });
}

function syncInstrument() {
  updateCursorVisuals();
  updateReadout();
  if (instrument) {
    instrument.updateAmbience(pointerState);
  }
}

function updateStatus() {
  statusText.textContent = activePhraseCount > 0
    ? activePhraseCount > 1
      ? "Layering Melodies"
      : "Playing Melody"
    : isCapturing
      ? "Listening to Motion"
      : isAudioEnabled
        ? "Move In The Field"
        : "Sleeping";
  updateReadout();
}

function positionFromEvent(event) {
  const rect = playfield.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
  };
}

function updatePointerState(event) {
  const nextPosition = positionFromEvent(event);
  const now = performance.now();
  const dt = Math.max(now - lastEventTime, 16);
  const dx = nextPosition.x - pointerState.x;
  const dy = nextPosition.y - pointerState.y;
  const distance = Math.sqrt(dx * dx + dy * dy);

  pointerState = {
    x: nextPosition.x,
    y: nextPosition.y,
    speed: clamp((distance / dt) * 140, 0, 1),
  };

  lastEventTime = now;
  syncInstrument();
}

async function enableAudio() {
  if (!audioContext) {
    audioContext = new AudioContext();
  }
  if (audioContext.state === "suspended") {
    await audioContext.resume();
  }
  if (!instrument) {
    instrument = new AmbientGestureInstrument(audioContext);
  }
  isAudioEnabled = true;
  toggleButton.textContent = "Audio Ready";
  updateStatus();
}

function buildPhraseFromGesture(points) {
  const averageX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const averageY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  const averageSpeed = points.reduce((sum, point) => sum + point.speed, 0) / points.length;
  const totalDistance = points.reduce((sum, point, index) => {
    if (index === 0) {
      return sum;
    }
    const previous = points[index - 1];
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    return sum + Math.sqrt(dx * dx + dy * dy);
  }, 0);
  const start = points[0];
  const end = points[points.length - 1];
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const angle = Math.atan2(-deltaY, deltaX);
  const root = quantizeToScale(57 + averageX * 5 + (0.5 - averageY) * 2);
  const phraseStretch = 1 + (1 - averageSpeed) * 0.22;
  const panBase = averageX * 0.34 - 0.17;
  const upward = deltaY < -0.06;
  const rightward = deltaX > 0.06;
  const steepUp = angle > 0.75 && angle < 2.35;
  const shallowUpRight = angle > 0.15 && angle <= 0.75;
  const shallowDownRight = angle < -0.15 && angle >= -0.75;
  const leftward = deltaX < -0.06;
  const distanceAmount = clamp(totalDistance * 1.6, 0, 1);
  const fastGesture = averageSpeed > 0.28;
  const veryFastGesture = averageSpeed > 0.45;
  const longGesture = distanceAmount > 0.45;
  const veryLongGesture = distanceAmount > 0.72;
  let middleInterval;
  let finalInterval;

  if (steepUp) {
    middleInterval = longGesture ? 9 : 7;
    finalInterval = veryLongGesture ? 16 : 14;
  } else if (shallowUpRight) {
    middleInterval = fastGesture ? 7 : 4;
    finalInterval = veryFastGesture || longGesture ? 12 : 11;
  } else if (shallowDownRight) {
    middleInterval = longGesture ? 5 : 2;
    finalInterval = fastGesture ? 7 : 5;
  } else if (leftward) {
    middleInterval = upward ? 4 : 2;
    finalInterval = longGesture ? 4 : 2;
  } else {
    middleInterval = upward
      ? (longGesture ? 9 : fastGesture ? 7 : 4)
      : (longGesture ? 7 : fastGesture ? 5 : 4);
    finalInterval = rightward
      ? (veryLongGesture ? 16 : veryFastGesture || longGesture ? 14 : 11)
      : (longGesture ? 11 : fastGesture ? 9 : 7);
  }

  const notes = [
    {
      midi: root,
      duration: (fastGesture ? 0.34 : 0.5 + distanceAmount * 0.05) * phraseStretch,
      gap: (fastGesture ? 0.1 : 0.18) * phraseStretch,
      pan: clamp(panBase - 0.05 + deltaX * 0.12, -0.3, 0.3),
      y: clamp(averageY + 0.1, 0.08, 0.92),
      motion: clamp(averageSpeed * 0.8 + distanceAmount * 0.08, 0.08, 0.62),
    },
    {
      midi: quantizeToScale(root + middleInterval),
      duration: (fastGesture ? 0.28 : 0.44 + distanceAmount * 0.04) * phraseStretch,
      gap: (fastGesture ? 0.1 : 0.2) * phraseStretch,
      pan: clamp(panBase + deltaX * 0.08, -0.3, 0.3),
      y: clamp(
        averageY * (0.9 - distanceAmount * 0.08) - Math.sin(angle) * 0.05,
        0.08,
        0.9
      ),
      motion: clamp(averageSpeed + distanceAmount * 0.12, 0.12, 0.82),
    },
    {
      midi: quantizeToScale(root + finalInterval),
      duration: (fastGesture ? 0.42 : 0.72 + distanceAmount * 0.08) * phraseStretch,
      gap: (fastGesture ? 0.1 : 0.18) * phraseStretch,
      pan: clamp(panBase + 0.06 + deltaX * 0.14, -0.3, 0.3),
      y: clamp(
        averageY * (0.82 - distanceAmount * 0.12) - Math.sin(angle) * 0.09,
        0.08,
        0.88
      ),
      motion: clamp(averageSpeed * 0.9 + distanceAmount * 0.12, 0.12, 0.78),
    },
  ];

  if (veryFastGesture || veryLongGesture) {
    notes.splice(2, 0, {
      midi: quantizeToScale(root + (steepUp ? 12 : shallowDownRight ? 4 : veryLongGesture ? 12 : 9)),
      duration: (0.22 + distanceAmount * 0.06) * phraseStretch,
      gap: 0.08 * phraseStretch,
      pan: clamp(panBase + 0.03 + deltaX * 0.08, -0.3, 0.3),
      y: clamp(
        averageY * (0.76 - distanceAmount * 0.1) - Math.sin(angle) * 0.07,
        0.08,
        0.86
      ),
      motion: clamp(averageSpeed + distanceAmount * 0.16, 0.2, 0.88),
    });
  }

  return {
    notes,
    chord: [root - 12, root - 5, root + (longGesture ? 9 : 7)].map(quantizeToScale),
    color: averageY,
  };
}

function delay(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function playGestureMelody(points) {
  if (!instrument || points.length < 2 || activePhraseCount >= 3) {
    return;
  }

  const phrase = buildPhraseFromGesture(points);
  const startTime = audioContext.currentTime + 0.02;
  const totalDuration = phrase.notes.reduce((sum, step) => sum + step.duration + step.gap, 0) + 0.9;
  const nextLayerCount = activePhraseCount + 1;
  const phraseLayer = instrument.createPhraseLayer(startTime, totalDuration, nextLayerCount);
  const padLayer = audioContext.createGain();
  padLayer.gain.value = 0.62;
  padLayer.connect(phraseLayer);

  for (const layer of activePhraseLayers) {
    instrument.duckPhraseLayer(layer, startTime);
  }
  activePhraseLayers.push(phraseLayer);

  activePhraseCount += 1;
  updateStatus();
  instrument.playPad(phrase.chord, phrase.color, startTime, totalDuration, padLayer);

  let scheduledTime = startTime + 0.12;

  for (const step of phrase.notes) {
    pointerState = {
      x: clamp((step.midi - 52) / 24, 0, 1),
      y: step.y,
      speed: step.motion,
    };
    syncInstrument();
    instrument.playNote(step, phrase.color, scheduledTime, phraseLayer);
    const waitTime = (step.duration + step.gap) * 1000;
    scheduledTime += step.duration + step.gap;
    await delay(waitTime);
  }

  pointerState = {
    ...pointerState,
    speed: 0,
  };
  activePhraseCount = Math.max(0, activePhraseCount - 1);
  activePhraseLayers = activePhraseLayers.filter((layer) => layer !== phraseLayer);
  syncInstrument();
  updateStatus();
}

function cancelGestureIdleTimer() {
  if (gestureIdleTimer !== null) {
    window.clearTimeout(gestureIdleTimer);
    gestureIdleTimer = null;
  }
}

function scheduleGestureFinish() {
  cancelGestureIdleTimer();
  gestureIdleTimer = window.setTimeout(() => {
    finishGesturePlayback();
  }, 240);
}

function startGestureCapture() {
  if (isCapturing || !isAudioEnabled) {
    return;
  }

  isCapturing = true;
  gesturePoints = [{ ...pointerState, speed: 0 }];
  drawGestureTrail(gesturePoints);
  updateStatus();
}

function finishGesturePlayback() {
  if (!isCapturing) {
    return;
  }

  cancelGestureIdleTimer();
  isCapturing = false;
  fadeGestureTrail();
  updateStatus();

  if (gesturePoints.length > 1) {
    playGestureMelody([...gesturePoints]);
  }
}

toggleButton.addEventListener("click", async () => {
  await enableAudio();
});

window.addEventListener("keydown", async (event) => {
  if (event.code === "Space") {
    event.preventDefault();
    await enableAudio();
  }
});

playfield.addEventListener("pointerenter", (event) => {
  updatePointerState(event);
  startGestureCapture();
  scheduleGestureFinish();
});

playfield.addEventListener("pointermove", (event) => {
  updatePointerState(event);
  startGestureCapture();
  gesturePoints.push({
    ...pointerState,
  });
  drawGestureTrail(gesturePoints);
  scheduleGestureFinish();
});

playfield.addEventListener("pointerleave", () => {
  finishGesturePlayback();
  if (!isCapturing) {
    pointerState = {
      ...pointerState,
      speed: 0,
    };
    syncInstrument();
  }
});

syncInstrument();
