# PitchMatch

Sing-back ear training. The app plays a note; you sing it back; it tells you exactly where you landed.

## Focus mode

Drill one note on repeat. Pick it in the Focus card, or tap any note under Practice → Your notes. Each rep plays the note on a different instrument (shuffled, every sound once per cycle; or keep one sound), then you land on it cold, judged like a practice landing. The card ranks the sounds by how often you land clean on them, so you can see which timbres throw you. Only the focus note's files are downloaded.

**Pocket mode** (in the Focus card) runs it hands-free with your eyes closed or the phone in a pocket: the screen stays awake (Wake Lock) behind a black lock screen that ignores stray touches (hold the button to unlock), results are sounds only, and every 2, 5 or 10 minutes it moves to a new note (untried notes first, then the ones you land least) and announces it by voice. The phone must stay unlocked: browsers stop the mic when the screen locks.

## Solfège mode

Memorize which solfège pairs make each interval, by syllable, not by name. Interval names are never spoken or sung.

**Pick one interval** in the card, e.g. Major 3rd. Every rep is one of its pairs from the major scale (do ↑ mi, fa ↑ la, sol ↑ ti) until you have them all memorized:

1. **Hear the key.** An I–IV–V–I cadence when the key is new, just the tonic chord after that. The key is random and changes every 5 reps or every rep, or you can fix it.
2. **Round 1: sing both notes, from memory.** The panel shows **fa ↑ ?** and you hear fa. Sing fa, then the note it goes up to, as two clear notes, and stop. Your second note is the answer: on the right syllable (within ±50¢) it counts toward memorizing the pair; anywhere else, the syllable you went to is logged. The panel then reveals the pair, with each note's tuning.
3. **Round 2: sing both on their syllables.** The pair plays while the panel names each note, then you sing both on them ("fa", "la"), judged the same way. Can be switched off.

No tapping: everything is sung. A pair is **memorized** after 3 right recalls in a row (round 1); a wrong one resets it. Pairs not yet memorized come up most, the ones you miss more often still. Once every pair of the interval is memorized, the app suggests the next one. When both intervals of a family are memorized, tap **Mix** (2nds, 3rds, 4ths · 5ths, 6ths, 7ths, All) to drill them together and tell them apart. Direction can be up, down, or both.

The log lists every pair, unmemorized first: how often you recalled it, how often you sang it clean (both notes in tune), and which syllable you went to instead.

The rule is spelled out under **The rule**. The major scale's only half steps are mi–fa and ti–do. Count the syllables to get the interval's number, and each half step between the two notes makes it a semitone smaller.

## Zigzag mode

For hearing fast passages that keep changing direction, like Hanon. When notes leap up and down quickly, the ear tends to split them into two lines, a high one and a low one (auditory stream segregation). You lose how they connect, while a run that keeps going one way stays a single line.

1. **Hear it fast.** A short pattern (3–8 notes) from the major scale, changing direction at every note (or every 1–3 notes), with moves from steps up to 5ths. A cadence plays first whenever the key changes.
2. **Sing it back** at your own pace, one clear note each, on any syllable. Detached or legato both work. Stop when you're done.
3. **See it** on a piano roll, read left to right like a DAW: a row per semitone, scale notes labelled in solfège and the ones between them thin and dark like black keys, so a half step (mi–fa, ti–do) is two touching rows and a whole step has a strip between. Each note of the pattern is a block in its column; where you sang it is a bar, green if right, red if wrong with the syllable you sang, and a dashed outline if you missed it. The status names the wrong ones ("note 3: you sang sol, it was fa").
4. **After a miss** you hear your take (per the playback setting), then the pattern at half speed with a playhead sweeping across the roll, and then **the same pattern again**, by ear, until you sing it clean. Skip gives you a new one. Only a pattern's first try moves the tempo and counts in the session score; every try is in the log.

**Master each pattern** (on by default): one pattern stays until you can sing it fast. It starts at the start tempo; the app plays it, four clicks carry on its pulse, and you sing it back **at that speed**. Clean and at least 85% of the step's tempo (measured from your note onsets) makes the next try a set percentage faster (+3% by default; 2–20% to choose), same pattern, and it carries straight on with no tap; at the goal (♩ 240 by default, i.e. 4 notes a second; 180–480 to choose) it's mastered and a new pattern starts. Right notes sung too slowly get "faster". A miss never moves you back: you stay at the speed you reached and go again. The pattern and that speed are remembered across Stop, a reload or another tab, until it's mastered; Skip starts a new pattern. The card shows the start, where you are, and the goal.

To read fast singing, the phrase reader is told how many notes to expect and scales its smoothing to your own beat (the phrase's length over the note count). On synthetic legato phrases it reads every note up to ♩ 480 (8 a second); sung slowly it behaves exactly as before, so wide vibrato still averages out.

**Tempo** counts every note as a beat, from ♩ 40 to 480. Hanon in 16ths at ♩ = 100 is ♩ = 400 here. With master mode off and "Speed up as I get them right" on, two clean patterns in a row make it 8% faster and a miss makes it 10% slower, so it settles where you get about seven in ten. Replaying a pattern before you sing holds the tempo. The card shows your fastest clean tempo, how many patterns you got clean first time, and every recent try with the wrong notes marked.

How the sung phrase is read (`js/zigzag.js`): the voiced frames are split at gaps, then wherever the pitch trend leaves the current note by more than half a semitone. The trend is a 150 ms centred average, about one vibrato cycle, so vibrato cancels out while a step comes through whole. Fragments shorter than 80 ms (slides, scoops) are dropped. The notes are then lined up with the pattern by edit distance, so one missing or extra note doesn't shift the rest. A note counts as right within ±50¢. On 500 random synthetic phrases with vibrato from 4.5–7 Hz, slides and drift, 498 were read exactly.

## Analyzer mode

No notes from the app and no scoring: press Start and your pitch scrolls live on a note-name scale that follows your voice, coloured by how close you are to the nearest note (green inside the in-tune window). Use it with your own piano: play a note, sing it, and compare the two lines.

## Practice mode

One note at a time, in a small range that widens as you improve.

1. **Home note.** On first run you sing any comfortable note; practice starts there.
2. **Find it.** The note plays (and replays whenever you go quiet). Sing and steer — the panel fades from red through amber to green. Hold green for 1.2 s. This is the only step where sliding is allowed.
3. **Land it.** Hear the note, then sing one short note cold. Green = landed, amber = right pitch but you scooped or wobbled, red = flat/sharp. The colour only appears after the note, so you can't steer into it.
4. A streak of clean landings (5 by default; 3–20 in Settings) makes a note solid and unlocks the next one — nearest to home, alternating above and below. Miss a new note three times running and you go back to finding it.
5. **Retention.** A streak right after hearing a note mostly proves short-term echo memory, so solid notes have to survive time: each one is checked cold at the start of every new day, and keeps returning as mixed review. Miss one twice and it's back in focus.

**Hear yourself.** After each note, **Hear me** (or `M`) plays the note you just sang, from just before its onset so a scoop is audible, then the target: an A/B you can hear. By default it also plays automatically after a miss (Settings → Sounds: only on tap / after a miss / after every note). Only your latest note is kept, in memory: it is overwritten on the next try, dropped on Stop, and never saved or sent anywhere.

**Count-in clicks** (on by default, both modes; Settings → Sounds → Clicks before you sing): after the reference note two metronome clicks play half a second apart and you come in on the next beat, so there's no guessing when the app is ready. The big panel shows WAIT until then and SING once the mic is open. The click is a few milliseconds of high-passed noise with no pitch, so it can't be read as singing.

**Result sounds** (on by default, both modes; Settings → Sounds → Result sound after you sing) let you practise with your eyes closed:

| You hear | It means |
|---|---|
| a bright tink | landed (two tinks: the note is now locked in) |
| a rising swoosh | you scooped up into it |
| a falling swoosh | you slid down into it |
| three quick pulses | on pitch but unsteady |
| two thuds, high then low | you were under the note |
| two thuds, low then high | you were over the note |
| one soft tick | not judged — too early, too short, or unreadable |

None of these has a musical pitch — the tink sits above 5 kHz with inharmonic partials and the rest are noise — so nothing competes with the next note in your ear.

**Silence before you sing** (Settings → Memory, both modes) adds a 2–8 s silent gap after the reference, to train holding a pitch in your head.

Short sessions spread through the day work better than one long one.

## Test mode

- **Try 1 is blind.** No visual — just your ear. Miss it and the note replays for **try 2 with a live pitch analyzer**.
- **Scoop detection.** The first 250 ms of your note is judged separately from the sustain. Every sung note has a short pitch transient at its start (around 120 ms even in trained singers), so an off-pitch start is graded by how long it lasts: a brief lean-in is reported but passes; if you're still 30¢+ off after 120 ms it's a scoop and a miss, even if you settle dead on. Both numbers are adjustable.
- **Tight scoring.** Default window is ±25¢ held steady for 1 s; go down to ±10¢ in Settings.
- **Key mode (optional).** Plays a scale or I–IV–V–I cadence first, then a random note from that key. Off by default: one random note in your range.
- **Log.** First-try %, second-try saves, scoops, and a hardest → easiest table by note, exact pitch or scale degree, with your flat/sharp tendency per note. Stored in your browser only.

## Run / deploy

No build step — it's a static site.

```bash
npm run dev    # http://localhost:5173
npm test       # pitch detector + scoring tests
```

Deploy on Vercel: import the repo, framework preset **Other**, no build command. The mic needs HTTPS (Vercel provides it) or localhost.

**Private repo on Vercel's Hobby plan:** Vercel only deploys commits whose author is the account owner, so commits must be authored with the owner's GitHub identity (this repo's local git config sets it). Commits by any other author show as "Blocked" in Vercel's Deployments list. The raw `88 keys in tune/` WAVs are kept out of the deployment by `.vercelignore`; turn on Vercel Authentication (Settings → Deployment Protection) so the site itself is private too.

## How the pitch analysis works

- Mic audio is taken raw (echo cancellation, noise suppression and auto-gain off — they bend pitch) and read in an AudioWorklet in fixed 512-sample hops.
- Pitch is YIN with parabolic refinement over a 2048-sample window: within ~1¢ on clean tones across the vocal range (`tests/core.test.mjs`).
- A note must start from silence to count, so humming along with the reference can't be scored.
- Verdict order: wrong octave → flat/sharp (median of the sustain) → scoop (onset vs. where you settled) → unsteady → hit.

## Piano samples

**EarMaster grand (default, private).** One recording per key from EarMaster 7's built-in piano, voiced the way EarMaster's FluidSynth plays it: a per-key low-pass tone filter, per-key level, and a clean 1.8 s release (`js/voicing.js`, from `PITCHMATCH_PIANO_VOICING.md`). "Brighter piano" in Settings drops the tone filter. Build from the 88 pitch-corrected renders with `node tools/build_earmaster.mjs "<88 keys in tune folder>"`, which writes `samples/earmaster/` (C2–C6, 320 kbps MP3, ~6.7 MB) and `js/earmaster.js`. **These recordings must not be redistributed: keep this repo and the deployment private.** Without them the app falls back to the Salamander piano.

**Instruments.** Electric piano, harpsichord, reed organ, nylon guitar, cello, strings, "ooh" voices, trumpet, tenor sax, clarinet and flute from the [FluidR3 GM SoundFont](https://packages.debian.org/fluid-soundfont-gm) (Frank Wen, MIT licence; the General MIDI set EarMaster's sounds come from). `node tools/build_gm.mjs /path/to/FluidR3_GM.sf2` renders them with FluidSynth (one note every 3 semitones, dry), and measures each with the app's detector and loudness meter, so every sound plays in tune (within 1.5¢) and at the same level. A few FluidR3 sounds were left out because their pitch reads unstably in the vocal range (vibraphone, "aah" choir, church organ).

**Levels.** Settings → Sounds has a master volume (after the limiter, so it never changes the sound). Every instrument is level-matched to the EarMaster piano going in (EBU R128, `tools/build_gm.mjs`) and then trimmed against it *as played*, through the real output chain, by `node tools/level_sounds.cjs` (needs Playwright) — a sustained tone holds the limiter down where a piano decays, so equal loudness going in isn't equal coming out. All instruments sit 1 dB under the piano.

**Salamander grand.**

[Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) by Alexander Holm, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Trimmed, shortened and re-encoded (via the [@audio-samples](https://github.com/darosh/samples-piano-mp3) npm packages); one sample every 3 semitones, C2–C6, ~600 KB.

**Loudness.** Raw piano samples differ by 10+ dB note to note and are mostly a spike followed by a quiet tail. Each note is level-matched (`gain` in `js/samples.js`), and the output runs through a limiter and soft clipper, so notes play about 6–10 dB louder than the raw samples without clipping. On iPhone/iPad, where Safari turns Web Audio down while the mic is capturing, playback is routed through an `<audio>` element instead (Settings → Sounds → iPhone loud-speaker fix).

Real piano strings are slightly out of 12-TET, so each sample is measured with the app's own detector and corrected at playback — the reference reads within 1¢ of the target on the same ruler that scores your voice. Falls back to a synth if samples can't load. Rebuild with `python3 tools/build_samples.py <download-dir>`.
