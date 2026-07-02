/**
 * Vibe Beatmaker - Audio Engine & UI Controller
 * Uses Web Audio API for real-time sound synthesis
 */

// --- STATE MANAGEMENT ---
let audioCtx = null;
let masterGainNode = null;
let analyserNode = null;

let isPlaying = false;
let bpm = 120;
let currentStep = 0;
let nextNoteTime = 0.0;     // When the next 16th note is due
const lookahead = 25.0;      // How frequently to call scheduler (in ms)
const scheduleAheadTime = 0.1; // How far ahead to schedule audio (in s)
let timerId = null;          // setInterval timer identifier
let guiLoopStarted = false;  // Flag to avoid duplicate GUI loops

// Grid data structure: 4 instruments x 16 steps
// 0 = kick, 1 = snare, 2 = hihat, 3 = synth
const gridState = {
    kick: new Array(16).fill(false),
    snare: new Array(16).fill(false),
    hihat: new Array(16).fill(false),
    synth: new Array(16).fill(false)
};

// Map instrument name to grid row index (helpful for rendering/saving)
const instruments = ['kick', 'snare', 'hihat', 'synth'];

// Preset beat patterns
const presets = {
    empty: {
        kick:  [false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false],
        snare: [false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false],
        hihat: [false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false],
        synth: [false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false]
    },
    synthwave: {
        kick:  [true,  false, false, false, true,  false, false, false, true,  false, false, false, true,  false, false, false],
        snare: [false, false, false, false, true,  false, false, false, false, false, false, false, true,  false, false, false],
        hihat: [true,  false, true,  false, true,  false, true,  false, true,  false, true,  false, true,  true,  false, true],
        synth: [true,  false, false, true,  false, false, true,  false, true,  false, false, true,  false, false, true,  false]
    },
    lofi: {
        kick:  [true,  false, false, false, false, false, false, false, false, true,  false, false, false, false, false, false],
        snare: [false, false, false, false, true,  false, false, false, false, false, false, false, true,  false, false, false],
        hihat: [true,  true,  true,  false, true,  true,  true,  false, true,  true,  true,  false, true,  true,  true,  false],
        synth: [true,  false, false, false, false, false, true,  false, false, false, true,  false, false, false, false, false]
    },
    techno: {
        kick:  [true,  false, false, false, true,  false, false, false, true,  false, false, false, true,  false, false, false],
        snare: [false, false, false, false, true,  false, false, false, false, false, false, false, true,  false, false, false],
        hihat: [false, false, true,  false, false, false, true,  false, false, false, true,  false, false, false, true,  true],
        synth: [true,  true,  false, true,  true,  false, true,  true,  false, true,  true,  false, true,  true,  false, true]
    },
    hiphop: {
        kick:  [true,  false, true,  false, false, false, false, false, true,  false, false, true,  false, false, false, false],
        snare: [false, false, false, false, true,  false, false, false, false, false, false, false, true,  false, false, false],
        hihat: [true,  false, true,  false, true,  false, true,  false, true,  false, true,  false, true,  false, true,  true],
        synth: [true,  false, false, false, false, false, false, true,  false, false, false, false, false, false, true,  false]
    }
};

// Pre-create White Noise Buffer (avoid recreating it on every hihat/snare stroke)
let noiseBuffer = null;

// --- INITIALIZE AUDIO CONTEXT ---
function initAudio() {
    if (audioCtx) return;
    
    // Create AudioContext compatible with multiple browsers
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextClass();
    
    // Master Gain Node for volume control
    masterGainNode = audioCtx.createGain();
    masterGainNode.gain.value = parseFloat(document.getElementById('volume-slider').value);
    
    // Analyser Node for visualizer
    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 256;
    
    // Connect nodes
    masterGainNode.connect(analyserNode);
    analyserNode.connect(audioCtx.destination);
    
    // Build white noise buffer
    const bufferSize = audioCtx.sampleRate * 1.0; // 1 second of noise
    noiseBuffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
        output[i] = Math.random() * 2.0 - 1.0;
    }
}

// --- SOUND SYNTHESIZERS ---

/**
 * Synthesizes a Kick Drum sound using a pitch-bent sine wave
 */
function playKick(time) {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.connect(gain);
    gain.connect(masterGainNode);
    
    osc.type = 'sine';
    
    // Pitch sweep: kick starts high (~150Hz) and sweeps down rapidly (~40Hz)
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(0.01, time + 0.15); // Drop frequency rapidly
    
    // Volume envelope: instant attack, rapid exponential decay
    gain.gain.setValueAtTime(1.0, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
    
    osc.start(time);
    osc.stop(time + 0.2);
}

/**
 * Synthesizes a Snare Drum using bandpass-filtered white noise + triangle oscillator punch
 */
function playSnare(time) {
    // 1. Noise Component (Snare wires/rattle)
    const noiseSource = audioCtx.createBufferSource();
    noiseSource.buffer = noiseBuffer;
    
    const noiseFilter = audioCtx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = 1000;
    noiseFilter.Q.value = 1.5;
    
    const noiseGain = audioCtx.createGain();
    noiseGain.gain.setValueAtTime(0.7, time);
    noiseGain.gain.exponentialRampToValueAtTime(0.01, time + 0.2);
    
    noiseSource.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(masterGainNode);
    
    // 2. Tone Component (Drum body punch)
    const osc = audioCtx.createOscillator();
    const oscGain = audioCtx.createGain();
    
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(180, time);
    osc.frequency.exponentialRampToValueAtTime(100, time + 0.08);
    
    oscGain.gain.setValueAtTime(0.8, time);
    oscGain.gain.exponentialRampToValueAtTime(0.01, time + 0.1);
    
    osc.connect(oscGain);
    oscGain.connect(masterGainNode);
    
    // Start components
    noiseSource.start(time);
    noiseSource.stop(time + 0.2);
    
    osc.start(time);
    osc.stop(time + 0.1);
}

/**
 * Synthesizes a Hi-Hat using highpass-filtered white noise
 */
function playHiHat(time) {
    const source = audioCtx.createBufferSource();
    source.buffer = noiseBuffer;
    
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 7500;
    
    const gain = audioCtx.createGain();
    // Fast decay for crisp "closed" hat
    gain.gain.setValueAtTime(0.4, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    
    source.connect(filter);
    filter.connect(gain);
    gain.connect(masterGainNode);
    
    source.start(time);
    source.stop(time + 0.06);
}

/**
 * Synthesizes a Synth Pluck note mapping step index to a beautiful A-minor pentatonic scale
 */
function playSynth(time, stepIndex) {
    const osc = audioCtx.createOscillator();
    const filter = audioCtx.createBiquadFilter();
    const gain = audioCtx.createGain();
    
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(masterGainNode);
    
    // A-Minor Pentatonic Scale: A3(220), C4(261.63), D4(293.66), E4(329.63), G4(392)
    const scale = [220.00, 261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33];
    // Map step index creatively to different scale degrees for melodic vibe
    const noteIndex = (stepIndex * 3) % scale.length;
    const freq = scale[noteIndex];
    
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    
    // Filter Sweep: high cutoff decaying quickly to sound pluck-like
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2500, time);
    filter.frequency.exponentialRampToValueAtTime(300, time + 0.35);
    
    // Envelope: Attack decay sustain release (ADSR)
    const attack = 0.005;
    const decay = 0.15;
    const sustainLevel = 0.2;
    const release = 0.15;
    
    gain.gain.setValueAtTime(0, time);
    // Attack
    gain.gain.linearRampToValueAtTime(0.5, time + attack);
    // Decay to Sustain
    gain.gain.exponentialRampToValueAtTime(sustainLevel, time + attack + decay);
    // Release
    gain.gain.setValueAtTime(sustainLevel, time + attack + decay + 0.1);
    gain.gain.exponentialRampToValueAtTime(0.001, time + attack + decay + 0.1 + release);
    
    osc.start(time);
    osc.stop(time + attack + decay + 0.1 + release + 0.05);
}

// --- SEQUENCER SCHEDULER (Lookahead clock) ---

// Queue to match audio schedule time with visual GUI updates
const notesInQueue = [];

function scheduler() {
    // Schedule notes until we reach nextNoteTime window
    while (nextNoteTime < audioCtx.currentTime + scheduleAheadTime) {
        scheduleNote(currentStep, nextNoteTime);
        advanceNote();
    }
}

function scheduleNote(step, time) {
    // Push note into queue for canvas/grid visual updates
    notesInQueue.push({ step: step, time: time });
    
    // Trigger synthesized sounds if grid is active
    if (gridState.kick[step]) playKick(time);
    if (gridState.snare[step]) playSnare(time);
    if (gridState.hihat[step]) playHiHat(time);
    if (gridState.synth[step]) playSynth(time, step);
}

function advanceNote() {
    // Advance nextNoteTime by 16th note duration
    const secondsPerBeat = 60.0 / bpm;
    // A 16th note is 1/4 of a beat
    nextNoteTime += 0.25 * secondsPerBeat;
    
    // Loop step sequencer index (16 steps)
    currentStep = (currentStep + 1) % 16;
}

// --- GUI SYNCHRONIZATION LOOP ---

let lastStepDrawn = -1;

function updateGUI() {
    if (!audioCtx) return;
    
    const currentTime = audioCtx.currentTime;
    
    // Clear notes from queue that have already played, keeping the latest one
    while (notesInQueue.length && notesInQueue[0].time < currentTime) {
        const playedNote = notesInQueue.shift();
        
        // Only update DOM if step actually changed (prevents thrashing)
        if (playedNote.step !== lastStepDrawn) {
            highlightCurrentStep(playedNote.step);
            lastStepDrawn = playedNote.step;
        }
    }
    
    // Continuous GUI loop
    requestAnimationFrame(updateGUI);
}

function highlightCurrentStep(step) {
    // Update step numbers display in header
    document.getElementById('current-step-display').innerText = `STEP: ${step + 1}`;
    
    // Set digital running time
    const runningTime = audioCtx.currentTime;
    const minutes = Math.floor(runningTime / 60).toString().padStart(2, '0');
    const seconds = Math.floor(runningTime % 60).toString().padStart(2, '0');
    const ms = Math.floor((runningTime % 1) * 100).toString().padStart(2, '0');
    document.getElementById('current-time-display').innerText = `${minutes}:${seconds}.${ms}`;
    
    // Highlight step grids
    const rows = document.querySelectorAll('.grid-row');
    rows.forEach(row => {
        const pads = row.querySelectorAll('.pad');
        const instrument = row.getAttribute('data-instrument');
        
        pads.forEach((pad, index) => {
            // Highlight moving track bar
            if (index === step) {
                pad.classList.add('current-step');
                // Trigger pulse animation if pad is active (programmed beat)
                if (pad.classList.contains('active')) {
                    pad.classList.remove('trigger-pulse');
                    // Force DOM reflow to restart animation
                    void pad.offsetWidth;
                    pad.classList.add('trigger-pulse');
                }
            } else {
                pad.classList.remove('current-step');
            }
        });
    });
}

// --- CANVAS VISUALIZER ---

function drawVisualizer() {
    const canvas = document.getElementById('visualizer');
    const canvasCtx = canvas.getContext('2d');
    
    // Match canvas width/height to its DOM layout (handles responsive changes)
    const resizeCanvas = () => {
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        canvas.width = rect.width * dpr;
        canvas.height = rect.height * dpr;
        canvasCtx.scale(dpr, dpr);
    };
    
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    
    const bufferLength = analyserNode ? analyserNode.frequencyBinCount : 128;
    const dataArray = new Uint8Array(bufferLength);
    
    function draw() {
        requestAnimationFrame(draw);
        
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        
        canvasCtx.clearRect(0, 0, width, height);
        
        // Draw background grid lines (cyberpunk neon look)
        canvasCtx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
        canvasCtx.lineWidth = 1;
        for (let i = 0; i < width; i += 40) {
            canvasCtx.beginPath();
            canvasCtx.moveTo(i, 0);
            canvasCtx.lineTo(i, height);
            canvasCtx.stroke();
        }
        
        // Fetch audio data
        if (analyserNode && isPlaying) {
            analyserNode.getByteFrequencyData(dataArray);
            
            // Draw glowing spectrum bars
            const barWidth = (width / bufferLength) * 2.5;
            let barHeight;
            let x = 0;
            
            for (let i = 0; i < bufferLength; i++) {
                barHeight = (dataArray[i] / 255) * height * 0.8;
                
                // Color gradient from cyan to magenta to purple
                const percent = i / bufferLength;
                let red, green, blue;
                if (percent < 0.5) {
                    // Cyan (#00f2fe) to Greenish (#0dfa93)
                    red = Math.floor(0 + percent * 2 * 13);
                    green = Math.floor(242 - percent * 2 * (242 - 250));
                    blue = Math.floor(254 - percent * 2 * (254 - 147));
                } else {
                    // Greenish to Magenta (#ff2a7a)
                    red = Math.floor(13 + (percent - 0.5) * 2 * (255 - 13));
                    green = Math.floor(250 - (percent - 0.5) * 2 * (250 - 42));
                    blue = Math.floor(147 + (percent - 0.5) * 2 * (122 - 147));
                }
                
                canvasCtx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
                
                // Shadow glow
                canvasCtx.shadowBlur = 8;
                canvasCtx.shadowColor = `rgba(${red}, ${green}, ${blue}, 0.5)`;
                
                // Draw bar
                canvasCtx.fillRect(x, height - barHeight, barWidth - 2, barHeight);
                
                x += barWidth;
            }
            // Reset shadow
            canvasCtx.shadowBlur = 0;
        } else {
            // Draw a steady pulse horizontal line if idle
            canvasCtx.beginPath();
            canvasCtx.strokeStyle = 'rgba(0, 242, 254, 0.4)';
            canvasCtx.lineWidth = 2;
            canvasCtx.shadowBlur = 10;
            canvasCtx.shadowColor = 'rgba(0, 242, 254, 0.6)';
            
            canvasCtx.moveTo(0, height / 2);
            for (let i = 0; i < width; i++) {
                const wave = Math.sin(i * 0.05 + Date.now() * 0.005) * 2;
                canvasCtx.lineTo(i, (height / 2) + wave);
            }
            canvasCtx.stroke();
            canvasCtx.shadowBlur = 0;
        }
    }
    
    draw();
}

// --- PLAYBACK CONTROLS ---

function play() {
    initAudio();
    
    // Resume audio context if browser suspended it (due to autoplay policy)
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
    
    if (isPlaying) return;
    
    isPlaying = true;
    currentStep = 0;
    nextNoteTime = audioCtx.currentTime + 0.05;
    
    // Start interval loop
    timerId = setInterval(scheduler, lookahead);
    
    // Start visual GUI update loop if not already running
    if (!guiLoopStarted) {
        guiLoopStarted = true;
        updateGUI();
    }
    
    // Update button states
    document.getElementById('play-btn').disabled = true;
    document.getElementById('pause-btn').disabled = false;
    document.getElementById('play-btn').classList.add('pulse-playing');
}

function pause() {
    if (!isPlaying) return;
    
    isPlaying = false;
    clearInterval(timerId);
    timerId = null;
    
    // Update button states
    document.getElementById('play-btn').disabled = false;
    document.getElementById('pause-btn').disabled = true;
    document.getElementById('play-btn').classList.remove('pulse-playing');
    
    // Clear moving tracker highlighted cells
    document.querySelectorAll('.pad').forEach(pad => {
        pad.classList.remove('current-step');
    });
}

function clearGrid() {
    // Reset state
    for (let inst in gridState) {
        gridState[inst].fill(false);
    }
    
    // Update UI pads
    document.querySelectorAll('.pad').forEach(pad => {
        pad.classList.remove('active');
        pad.classList.remove('trigger-pulse');
    });
    
    // Reset select dropdown
    document.getElementById('preset-select').value = 'empty';
}

function loadPreset(presetName) {
    const preset = presets[presetName];
    if (!preset) return;
    
    clearGrid();
    
    // Apply preset mapping
    for (let inst in preset) {
        gridState[inst] = [...preset[inst]];
        
        // Select matching row and toggle pads
        const row = document.querySelector(`.grid-row[data-instrument="${inst}"]`);
        if (row) {
            const pads = row.querySelectorAll('.pad');
            pads.forEach((pad, index) => {
                if (gridState[inst][index]) {
                    pad.classList.add('active');
                }
            });
        }
    }
}

function generateRandomBeat() {
    clearGrid();
    
    // Rules-based randomizer for rhythmic patterns
    for (let i = 0; i < 16; i++) {
        // Kick: Strong beats (0, 8), standard backbeats
        if (i === 0 || i === 8) {
            gridState.kick[i] = true;
        } else if (i === 4 || i === 12) {
            gridState.kick[i] = Math.random() > 0.4;
        } else if (i % 2 === 0) {
            gridState.kick[i] = Math.random() > 0.85;
        }
        
        // Snare: Backbeat on 4 and 12
        if (i === 4 || i === 12) {
            gridState.snare[i] = true;
        } else if (i % 4 === 2) {
            gridState.snare[i] = Math.random() > 0.9;
        }
        
        // Hihats: Standard running patterns
        if (i % 2 === 0) {
            gridState.hihat[i] = Math.random() > 0.3; // High chance on beats
        } else {
            gridState.hihat[i] = Math.random() > 0.7; // Lower chance offbeats
        }
        
        // Synth: Melodic embellishments
        if (i % 3 === 0 || i % 4 === 1) {
            gridState.synth[i] = Math.random() > 0.75;
        }
    }
    
    // Draw changes to screen
    instruments.forEach(inst => {
        const row = document.querySelector(`.grid-row[data-instrument="${inst}"]`);
        if (row) {
            const pads = row.querySelectorAll('.pad');
            pads.forEach((pad, index) => {
                if (gridState[inst][index]) {
                    pad.classList.add('active');
                }
            });
        }
    });
    
    // Highlight drop-down to indicate user customized it
    document.getElementById('preset-select').value = 'empty';
}

// --- PIANO JAM SYSTEM ---

const pianoNotes = {
    KeyA: { freq: 261.63, note: 'C4' },
    KeyS: { freq: 293.66, note: 'D4' },
    KeyD: { freq: 329.63, note: 'E4' },
    KeyF: { freq: 349.23, note: 'F4' },
    KeyG: { freq: 392.00, note: 'G4' },
    KeyH: { freq: 440.00, note: 'A4' },
    KeyJ: { freq: 493.88, note: 'B4' },
    KeyK: { freq: 523.25, note: 'C5' }
};

function playPianoSound(freq) {
    if (!audioCtx) return;
    
    const osc = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    const filter = audioCtx.createBiquadFilter();
    const gain = audioCtx.createGain();
    
    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(masterGainNode);
    
    osc.type = 'triangle';
    osc.frequency.value = freq;
    
    osc2.type = 'sawtooth';
    osc2.frequency.value = freq * 1.003;
    const subGain = audioCtx.createGain();
    subGain.gain.value = 0.12;
    osc2.disconnect(filter);
    osc2.connect(subGain);
    subGain.connect(filter);
    
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, audioCtx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(400, audioCtx.currentTime + 0.5);
    
    const now = audioCtx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.5, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
    
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.75);
    osc2.stop(now + 0.75);
}

// --- EVENT BINDING ---


document.addEventListener('DOMContentLoaded', () => {
    // 1. Pad Toggles
    const pads = document.querySelectorAll('.pad');
    pads.forEach(pad => {
        pad.addEventListener('click', (e) => {
            // Lazy initialize audio Context to follow browser autoplay security policies
            initAudio();
            
            const step = parseInt(pad.getAttribute('data-step'));
            const row = pad.closest('.grid-row');
            const inst = row.getAttribute('data-instrument');
            
            // Toggle state
            gridState[inst][step] = !gridState[inst][step];
            
            // Toggle visual class
            pad.classList.toggle('active');
            
            // Trigger a single auditory preview tap if audio context is active
            if (gridState[inst][step] && audioCtx) {
                if (audioCtx.state === 'suspended') audioCtx.resume();
                const now = audioCtx.currentTime;
                if (inst === 'kick') playKick(now);
                if (inst === 'snare') playSnare(now);
                if (inst === 'hihat') playHiHat(now);
                if (inst === 'synth') playSynth(now, step);
            }
        });
    });
    
    // 2. Playback Action Buttons
    document.getElementById('play-btn').addEventListener('click', play);
    document.getElementById('pause-btn').addEventListener('click', pause);
    document.getElementById('clear-btn').addEventListener('click', clearGrid);
    
    // 3. Tempo Slider & Realtime Label update
    const bpmSlider = document.getElementById('bpm-slider');
    bpmSlider.addEventListener('input', (e) => {
        bpm = parseInt(e.target.value);
        document.getElementById('bpm-val').innerText = `${bpm} BPM`;
    });
    
    // 4. Volume Slider & Realtime Label update
    const volumeSlider = document.getElementById('volume-slider');
    volumeSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        if (masterGainNode) {
            masterGainNode.gain.value = val;
        }
        document.getElementById('volume-val').innerText = `${Math.round(val * 100)}%`;
    });
    
    // 5. Presets Selector
    const presetSelect = document.getElementById('preset-select');
    presetSelect.addEventListener('change', (e) => {
        initAudio();
        loadPreset(e.target.value);
    });
    
    // 6. Generative Vibe Button
    document.getElementById('generate-btn').addEventListener('click', () => {
        initAudio();
        generateRandomBeat();
    });
    
    // 7. Piano mouse clicks binding
    const pianoKeys = document.querySelectorAll('.piano-key');
    pianoKeys.forEach(key => {
        key.addEventListener('mousedown', () => {
            initAudio();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            
            const keyId = key.getAttribute('data-key');
            const noteInfo = pianoNotes[keyId];
            if (noteInfo) {
                playPianoSound(noteInfo.freq);
                key.classList.add('active');
            }
        });
        const releaseKey = () => key.classList.remove('active');
        key.addEventListener('mouseup', releaseKey);
        key.addEventListener('mouseleave', releaseKey);
    });

    // 8. Hotkeys (Space & Escape & Piano keys A-K)
    document.addEventListener('keydown', (e) => {
        // Prevent default browser scroll on space press
        if (e.code === 'Space') {
            e.preventDefault();
            initAudio();
            if (isPlaying) {
                pause();
            } else {
                play();
            }
        }
        if (e.code === 'Escape') {
            clearGrid();
        }
        
        // Live Piano keyboard mapping
        if (pianoNotes[e.code]) {
            if (e.repeat) return;
            initAudio();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            
            const noteInfo = pianoNotes[e.code];
            playPianoSound(noteInfo.freq);
            
            const keyEl = document.querySelector(`.piano-key[data-key="${e.code}"]`);
            if (keyEl) {
                keyEl.classList.add('active');
            }
        }
    });
    
    document.addEventListener('keyup', (e) => {
        if (pianoNotes[e.code]) {
            const keyEl = document.querySelector(`.piano-key[data-key="${e.code}"]`);
            if (keyEl) {
                keyEl.classList.remove('active');
            }
        }
    });
    
    // Start Visualizer continuous background canvas loop (draws flat lines until audio plays)
    drawVisualizer();
    
    // Load Synthwave as default preset for a great initial experience
    loadPreset('synthwave');
    document.getElementById('preset-select').value = 'synthwave';
});
