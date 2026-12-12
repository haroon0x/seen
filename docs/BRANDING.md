# Branding

Seen brand files live in `assets/branding/`. This guide covers when to
use each one and how they should look in use.

## Files

| File | Use it for |
| --- | --- |
| `assets/branding/logo.svg` | The main mark. Use it in the README, docs, and headers |
| `assets/branding/mascot.png` | See, the mascot. Transparent PNG for the app and docs on paper ground |
| `assets/branding/mascot-card.png` | See on a paper background card, for README embeds where dark mode would swallow the black outfit |
| `assets/branding/hero-banner.png` | Wide README hero banner, 1600x800, mascot in a vermilion ring on paper |
| `assets/branding/demo-terminal.svg` | Terminal demo card built from real recorded output in `demo/demo.cast` |
| `assets/branding/mascot-head.png` | Head crop of See for small sizes in the app (40px and up) |
| `assets/branding/social-preview.svg` | GitHub social preview source, 1280x640. Convert to PNG at upload time (GitHub does not accept SVG there), and re-render it when the mascot changes |

There is one logo file and one mascot with a head crop today. Brand files
do not have dark or light variants, so place the mascot on paper ground or
on a fixed paper chip in dark UI.

## Logo

The logo is a geometric eye: an ink outline, a warm paper inner eye, a
vermilion iris, and an ink pupil. The bold fills keep it readable at
small sizes, like the 72px use at the top of the README.

## Mascot: See

See is a miniature vinyl man: slick hair, strong jaw, black sunglasses,
black turtleneck, arms crossed, a small laptop under one arm. Big head
proportions keep him friendly. The stance keeps him cool.

- See is calm and pays attention to small text.
- See keeps what he finds. The memory stays on the machine.
- See is confident, not cute for its own sake.

Use See beside a heading or next to a short block of text. Keep it small
(64px to 96px in docs). Never on security, privacy, error, or destructive
surfaces.

## Palette

The palette below matches the `:root` values in `web/src/styles.css`
and the fills in `logo.svg`. The mascot is a rendered PNG in brand colors.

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
- In the app, the mascot head may appear on welcoming surfaces (splash,
  first-run card, empty states) on a fixed paper chip. Never on security,
  privacy, error, or destructive surfaces.

Do not:

- Do not stretch or squash the logo.
- Do not recolor the mascot.
- Do not put the mascot on dark surveillance imagery.
