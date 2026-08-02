```markdown id="70491"
# Project Plan: Anki Stream - A Passive Anki Audio Trainer

## Goal

Build a simple web app named Anki Stream that converts Anki decks into a hands-free audio learning experience.

The user can start a session and learn while doing other activities.

Flow:

1. Play target language audio.
2. Wait configurable thinking time.
3. Play answer/native language audio.
4. Wait configurable pause.
5. Continue automatically.

No interaction required during playback.

---

# Tech Stack

Use:

- Vite
- Vanilla JavaScript (no React/Vue/etc.)
- Tailwind CSS
- Static website output

Requirements:

- No backend.
- No database.
- Must be deployable by serving the generated `dist` folder from a VPS.

Use the build system to:

- Split code into multiple JS modules.
- Bundle assets.
- Generate hashed filenames for cache busting.

---

# MVP Features

## Import Anki Deck

Allow user to upload an `.apkg` file.

Support simple cards:

Extract:

- Front text
- Back text
- Audio files

Ignore for MVP:

- Complex templates
- Cloze cards
- Images
- Advanced Anki features

---

# Playback Engine

For each card:
```

Play prompt audio
↓
Wait thinking timer
↓
Play answer audio
↓
Wait pause timer
↓
Next card

```

The session continues automatically.

---

# Settings

User configurable:

## Direction

- Target language → native language
- Native language → target language

## Order

- Sequential
- Random

## Timers

Configurable:

- Thinking delay before answer
- Pause after answer

## Repetition

- Number of times each card is played

---

# Audio

Priority:

1. Use audio included in Anki deck.
2. Fallback to browser TTS if audio is missing.

Support common browser audio formats.

---

# UI

Keep minimal.

Pages/components:

## Upload

- Select `.apkg`
- Show deck name
- Show card count

## Settings

Controls for:
- Direction
- Timers
- Order
- Repetitions

## Player

Show:
- Current card number
- Progress
- Pause
- Stop

The app should work without looking at the screen.

---

# Suggested Structure

```

src/
main.js
anki/
parser.js
models.js
audio/
player.js
tts.js
session/
scheduler.js
manager.js
ui/
settings.js
player.js

```

---

# Development Steps

1. Create Vite vanilla JS project.
2. Configure Tailwind CSS.
3. Implement Anki upload and parsing.
4. Extract cards and media.
5. Implement audio queue.
6. Add timers and session settings.
7. Build minimal UI.
8. Test with real Anki language decks.
9. Build production bundle.
10. Deploy `dist/` as static website.

---

# Success Criteria

The MVP is complete when:

- User uploads an Anki `.apkg`.
- App extracts cards and audio.
- User starts playback.
- Audio prompts and answers play automatically.
- Configurable delays work.
- User can learn hands-free.
- New builds generate cache-busted assets.
- App runs entirely as a static website.
```
