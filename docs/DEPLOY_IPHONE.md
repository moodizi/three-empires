# Publishing Three Empires and playing it on your iPhone

The game is a static website (the `web/` folder). GitHub Pages hosts it for free for public repositories. Screen names on github.com change from time to time; if a label differs slightly, look for the closest one.

## What you have
- `three-empires-site.zip`: ONLY the finished site (14 files). Use this for Route A.
- `three-empires.zip`: the whole project (source, data, tools, tests, workflows). Use this for Route B.

## Route A (recommended first): upload the finished site, no build step
1. In Files, tap `three-empires-site.zip` to unzip it. You get a folder `three-empires-site` containing `index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest`, `.nojekyll`, and folders `icons` and `data`. (If `.nojekyll` is hidden, skip it; it is optional.)
2. Safari: github.com, sign in, tap your profile > Your repositories > New. Name it `three-empires`, choose **Public**, tick "Add a README", Create repository.
3. In the repo tap **Add file > Upload files**. Choose the files that are directly inside `three-empires-site` (index.html, app.js, style.css, sw.js, manifest.webmanifest). Tap **Commit changes**.
4. Icons: in Safari open `https://github.com/YOUR-NAME/three-empires/upload/main/icons` (replace YOUR-NAME). Choose the 3 PNG files in the `icons` folder, Commit changes.
5. Data: open `https://github.com/YOUR-NAME/three-empires/upload/main/data`. Choose all 5 files in the `data` folder (map.json, borders.json, basemap.json, trade.json, ids.bin), Commit changes. The upload page puts files in the folder named in the address, which is how folders are created on a phone.
6. Repo **Settings > Pages**. Under "Build and deployment" set Source = **Deploy from a branch**, Branch = `main`, folder `/ (root)`, Save.
7. Wait 1 to 3 minutes. The Pages screen shows "Your site is live at https://YOUR-NAME.github.io/three-empires/".

## Play it
1. Open that address in Safari. First load downloads about 2 MB and caches it for offline use.
2. Open the in-game menu (top right): it should say "Offline ready". Turn on Airplane Mode and reload once to confirm.
3. Share button > **Add to Home Screen** for a full-screen app icon. Important iOS behaviour: the home-screen app and the Safari tab keep SEPARATE saved games. Pick one place to play, or use Menu > Export save / Import save to move a game between them.
4. iOS may clear website storage for sites you have not opened in about a week (home-screen apps are normally exempt). Export saves you care about.

## Updating later
Upload the new files over the old ones (same steps; GitHub replaces files of the same name). On the phone open the game, Menu > **Check for updates**; if a newer build is found, close the app fully and reopen it. The menu shows the build code so you can compare.

## Route B: full project with automatic build (needs a place to run git)
A phone cannot push a whole folder tree from Safari. Options: GitHub Codespaces (a browser-based editor, free monthly allowance; check Settings > Billing for your quota) or a Git app such as Working Copy (pushing may need its paid unlock).
1. Create an empty public repo, open it in a Codespace (Code > Codespaces > Create).
2. In the Explorer, upload `three-empires.zip`, then in the Terminal: `unzip -o three-empires.zip && cp -r three-empires/. . && rm -rf three-empires three-empires.zip`
3. `git add -A && git commit -m "Three Empires" && git push`
4. Settings > Pages > Source = **GitHub Actions**. Each push then runs checks (boundary lint, type-check, tests), builds the game, and publishes `web/`. Progress is under the Actions tab.
Do not use Route A and Route B on the same repo at the same time (they need different Pages sources).

## If something fails
- Blank page or "Could not start": the data folder is incomplete. Confirm all 5 files exist in `data/` on GitHub.
- 404 on the address: Pages is still publishing, or the source/branch setting was not saved.
- Old version showing: Menu > Check for updates, then fully close and reopen.
- Paths are relative, so the game works at any address (`/three-empires/` or a custom domain).
