# Branding

Seen brand files live in `assets/branding/`. This guide covers when to
use each one and how they should look in use.

## Files

| File | Use it for |
| --- | --- |
| `assets/branding/logo.svg` | The main mark. Use it in the README, docs, and headers |
| `assets/branding/mascot.svg` | See, the mascot. Use it sparingly, at a small size |

There is one logo file and one mascot file today. There are no dark or
light variants.

## Logo

The logo is a geometric eye: an ink outline, a warm paper inner eye, a
vermilion iris, and an ink pupil. The bold fills keep it readable at
small sizes, like the 72px use at the top of the README.

## Mascot: See

See is a small round eye creature with a tiny sage wing, ink feet, and a
warm paper frame card with two text lines on it.

- See is calm and pays attention to small text.
- See looks sideways, like it just noticed something on screen.
- See keeps what it finds. The memory stays on the machine.

Use See beside a heading or next to a short block of text. Keep it small.

## Palette

The palette below matches the `:root` values in `web/src/styles.css`
and the fills in `logo.svg` and `mascot.svg`.

| Role | Hex |
| --- | --- |
| Paper | `#f3eee5` |
| Surface | `#fbf8f2` |
| Ink | `#17130f` |
| Secondary ink | `#3b332b` |
| Muted | `#7d7468` |
| Accent (vermilion) | `#d3462b` |
| Sage | `#5d7358` |
| Gold | `#b28642` |
| Sky | `#587589` |

The web app also has dark values under `[data-theme="dark"]` in the same
file, like bg `#0e0d0b` and accent `#ec6a4c`. The brand files do not have
a dark variant, so place them on paper or surface ground.

## Typography

Brand assets use the system stack only. No webfont is loaded or embedded
in the logo or the mascot:

`system-ui, -apple-system, "Segoe UI", sans-serif`

The web app uses its own fonts in `web/src/styles.css`. Those are product
UI fonts, not brand asset fonts, so keep them out of exported SVGs.

## Voice

- Write short, plain sentences. Say what the thing does.
- Contractions are fine, used sparingly.
- Use one word for one thing. A frame is one captured piece of window text.
- Skip hype words that promise a change. Name the action instead.
- No exclamation marks in copy.
- No em dashes. Use a comma, a colon, or a period instead.

## Do and do not

Do:

- Keep the logo square and give it a little clear space around it.
- Use the mascot small, beside text, not as a large hero image.
- Put both files on paper or surface ground.

Do not:

- Do not stretch or squash the logo.
- Do not recolor the mascot.
- Do not put the mascot on dark surveillance imagery.
