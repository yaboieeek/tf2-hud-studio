# TF2 HUD Studio - hosted editor

Unofficial fan-made, noncommercial HUD editing tool for Team Fortress 2. This static site contains editor/generator code and licensed Font Awesome/Barlow assets. It does not redistribute Valve retail resource archives, extracted textures/fonts, localization files, screenshots, maps, or music.

## First use

1. Download HUD-Studio-Pack-Generator.zip from the site and extract it to a normal folder. Install Node.js 22+ if needed (https://nodejs.org/en/download/).
2. Double-click Generate-Pack.cmd. It detects the game through your local Steam libraries or asks you to paste the Team Fortress 2 folder. No existing HUD or portable editor is required. The generator prints the exact .hudpack path beside the launcher.
3. Open the site and choose that .hudpack. The file is decoded in your browser and cached in browser-local IndexedDB. No asset pack or design is uploaded. You can forget the cached pack using the Asset pack button. If browser storage is disabled, import again next session.

Advanced: run node hud-projects/podium-probe/studio/generate-stock-pack.mjs "path/to/Team Fortress 2" "output.hudpack" from the extracted generator. For users with a compatible portable HUD-Studio.html, the older make-local-pack.mjs converter remains available.

Keep asset packs private. Do not upload retail game assets, private designs, or packs to this repository. Only load packs and designs you created or trust. The generator reads stock resources, not Steam inventory or custom mods; it never modifies TF2.

## Editor and export

The hosted version keeps the native HUD editing, Screens, schemes, text, media imports, presets, undo and local autosave features. The custom live-player showcase map and generated startup config are deliberately disabled. Optional player displays use stock model references only. Gameplay and inventory previews are samples, not live TF2. Native resource edits still require retail testing.

Export HUD creates one 00-podium-five folder in a ZIP. Close TF2 and back up your previous HUD before installing. The export does not install a map, VScript or autoexec config. This site cannot access your game installation, Steam account or inventory.

## Deployment

Serve only this directory as a static site; GitHub Pages project subpaths work because all references are relative. Do not upload the private-assets directory or portable HUD HTML. No backend or API keys are needed.

See NOTICE.txt for rights and attribution. Valve and Team Fortress 2 are trademarks of Valve Corporation; this project is not affiliated with or endorsed by Valve.
