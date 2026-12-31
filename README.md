# TF2 HUD Studio - hosted editor

Unofficial fan-made, noncommercial HUD editing tool for Team Fortress 2. This static site contains the editor code only; it does not redistribute Valve retail resource archives, extracted textures/fonts, localization files, screenshots, maps, or music.

## First use

1. Keep a compatible local portable HUD-Studio.html from your own TF2 setup. The current compatible version has the native Screens and Text tabs.
2. Download make-local-pack.mjs from this site and install Node.js (v22 or newer recommended). Run locally:
       node make-local-pack.mjs "path/to/HUD-Studio.html" "HUD-Studio-Local-Assets.hudpack"
3. Open this site and choose that .hudpack file. The file is decoded in your browser and cached in browser-local IndexedDB. No asset pack or design is uploaded. You can forget the cached pack using the Asset pack button. If browser storage is disabled, import again next session.

The converter does not create a pack directly from a Steam installation yet; it converts a compatible local portable editor you already have. Keep asset packs private. Do not upload retail game assets, private designs, or packs to this repository. Only load packs and designs you created or trust.

## Editor and export

The hosted version keeps the native HUD editing, Screens, schemes, text, media imports, presets, undo and local autosave features. The custom live-player showcase map and generated startup config are deliberately disabled. Optional player displays use stock model references only. Gameplay and inventory previews are samples, not live TF2. Native resource edits still require retail testing.

Export HUD creates one 00-podium-five folder in a ZIP. Close TF2 and back up your previous HUD before installing. The export does not install a map, VScript or autoexec config. This site cannot access your game installation, Steam account or inventory.

## Deployment

Serve only this directory as a static site; GitHub Pages project subpaths work because all references are relative. Do not upload the private-assets directory or portable HUD HTML. No backend or API keys are needed.

See NOTICE.txt for rights and attribution. Valve and Team Fortress 2 are trademarks of Valve Corporation; this project is not affiliated with or endorsed by Valve.
