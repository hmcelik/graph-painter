# Graph Painter

Paint pixel art on your GitHub contribution graph. Draw it, preview it over your real activity, and publish it in one click.

```text
..4.....4..        4444        .44.44.
...4...4...     .4444444444.   4334334
..4444444..     444444444444   4333334
.44.444.44.     444..44..444   4333334
44444444444     444444444444   .43334.
4.4444444.4     ...44..44...   ..434..
...44.44...     .44..44..44.   ...4...
```

## Use it in your browser

Nothing to install. You need a GitHub account.

1. Open [Graph Painter](https://hmcelik.github.io/graph-painter/), choose a year and draw something.
2. Follow **Create your art repository**, keep the settings as they are and press **Create repository**. You only do this once.
3. Back on the site, type your GitHub username and press **Send to GitHub**.
4. A GitHub tab opens with everything filled in. Press **Create**. The drawing appears on your profile in a few minutes.

To add more later, press **Load earlier drawing** first. The site can't erase; the local app can.

## Use it on your computer

The local app publishes in one click, shows your real contributions while you draw, and can erase. You need [Node.js](https://nodejs.org) 20 or newer, git, and the [GitHub CLI](https://cli.github.com) signed in with `gh auth login`.

```bash
npx github:hmcelik/graph-painter
```

It opens in your browser and runs only on your computer.

## What it does

- **Paint** with four shades, fill, move, flip, center, undo and redo.
- **Add** ready-made sprites, text, images (PNG, JPEG, SVG and more) or `.txt` drawings.
- **Preview** the result in GitHub's light or dark theme, on top of your real contributions, with the commit count of every square.
- **Edit earlier drawings** (local app): erase their pixels, or pick them up to move and redraw.
- **Choose a year**, or the last 12 months.
- **Random activity** spreads the number of commits you choose over the number of days you choose. Spread again until you like it. Saved drawings and share links leave it out.
- **Publish** to a new repository, or keep adding drawings to the same one. You can also download a script that makes a new one.
- **Save** a drawing as text, or share it as a link.

Shortcuts: `1`–`4` pick a shade, `B` brush, `E` eraser, `F` fill, `V` move, `Ctrl`/`Cmd`+`Z` undo. On the canvas, use the arrow keys and `Space`.

### Text drawings

Up to 7 rows (Sunday to Saturday) and 54 columns. `.` is empty and `1`–`4` go from light to dark.

## How it works

GitHub shades each day by comparing it with your busiest day. Graph Painter reads your real contributions, works out how many commits each pixel needs, and creates them with those dates in a new repository. The preview follows the pattern seen on real graphs; GitHub doesn't document the exact rule, so shades can differ slightly.

**Strength** sets how far the drawing stands above your real activity. **Custom** sets the commits on the busiest day yourself, which also controls the total on a year with no activity.

Good to know:

- The commits count towards your contribution total. The generated README says they are generated and aren't real work, including random activity.
- Real activity stays visible around the drawing. Quiet years look cleanest.
- Art on the last 12 months slides left every week. Art on a calendar year stays put.
- One drawing can use up to 20,000 commits.
- Erasing earlier pixels rewrites the art repository's history. GitHub would keep counting the old commits, so the app briefly switches the repository's default branch, which makes GitHub recount. The repository's drawings can disappear from your graph for a few minutes while it does.
- Painting a year before you joined GitHub adds every year since then to your profile, and those years may stay after you delete the drawing. The app warns you first.
- **To remove drawings**, delete their repository. Your real contributions aren't affected.

## Privacy and safety

- It uses your existing `gh` sign-in and never sees or stores your token.
- Commits use your GitHub `noreply` address, so your email stays private.
- It only pushes to a repository it has just created, or to one that holds nothing but Graph Painter commits. It rewrites history only there, only when you erase, and only if nothing changed on GitHub in the meantime.
- Uploaded images stay in your browser.
- The local server accepts requests only from its own page on your computer.

## Hosted version

The site in `web` works without installing anything. Visitors create an art repository from [the template](template), and the site opens a pre-filled issue there. The repository's own GitHub Action (`action.yml`) reads the drawing, checks real contributions, makes the commits and closes the issue. The site never signs in to GitHub. The Action ignores issues from anyone but the repository's owner.

To host your own copy:

1. Change `SITE` and `TEMPLATE` in `web/core.js`, and the action name in `template/.github/workflows/paint.yml`.
2. Tag the repository `v1`.
3. Publish the contents of `template` as a separate public repository and mark it as a template.
4. Set **Settings → Pages → Source** to **GitHub Actions** and run the Pages workflow.

Art repositories made this way are edited on the site, not in the local app.

## Contributing

There are no dependencies and no build step.

```bash
npm start
npm test
```

| Path | Contents |
| --- | --- |
| `web/core.js` | Dates, shades, text, images, and commit generation |
| `web/sprites.js` | Ready-made drawings: add yours here |
| `web/app.js` | The browser app |
| `src/` | The local server and publishing |
| `action/` | The GitHub Action behind the hosted version |
| `template/` | Files for the art repository template |

The tests publish to a local stand-in for GitHub, so they never touch your account.

## License

[MIT](LICENSE). Not affiliated with GitHub.
