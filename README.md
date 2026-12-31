# TF2 HUD Studio - hosted editor

Unofficial fan-made, noncommercial HUD editing tool for Team Fortress 2. This static site contains editor/generator code and licensed Font Awesome/Barlow assets. It does not redistribute Valve retail resource archives, extracted textures/fonts, localization files, screenshots, maps, or music.

## First use

1. In Steam, right-click Team Fortress 2 > Manage > Browse local files to find the game installation folder.
2. Open this site, choose Team Fortress 2 folder, then select the full directory that contains tf, hl2 and platform. This uses read-only browser folder permission in supported browsers, or the standard directory picker fallback.
3. Wait while the browser reads only the required native archive ranges/resources, then edit your HUD. No prior editor, Node.js or separate setup download is required. The private pack and design are cached locally in IndexedDB/local storage; nothing is uploaded. You can forget the cached pack using the Asset pack button.

If browser folder access is blocked, download HUD-Studio-Pack-Generator.zip, extract it, install Node.js 22+ if needed (https://nodejs.org/en/download/), and double-click Generate-Pack.cmd. It finds TF2 or prompts for the folder, then prints a private .hudpack filename. Import that file into the site. Existing compatible packs and the portable-HTML converter remain supported.

Keep asset packs private. Do not upload retail game assets, private designs, or packs to this repository. Only load packs and designs you created or trust. The generator reads stock resources, not Steam inventory or custom mods; it never modifies TF2.

## Editor and export

The hosted version keeps the native HUD editing, Screens, schemes, text, media imports, presets, undo and local autosave features. The custom live-player showcase map and generated startup config are deliberately disabled. Optional player displays use stock model references only. Gameplay and inventory previews are samples, not live TF2. Native resource edits still require retail testing.

Export HUD creates one 00-podium-five folder in a ZIP. Close TF2 and back up your previous HUD before installing. The export does not install a map, VScript or autoexec config. The site reads only the game directory you explicitly select, cannot access your Steam account or inventory, and never writes game files.

## Deployment

Serve only this directory as a static site; GitHub Pages project subpaths work because all references are relative. Do not upload the private-assets directory or portable HUD HTML. No backend or API keys are needed.

See NOTICE.txt for rights and attribution. Valve and Team Fortress 2 are trademarks of Valve Corporation; this project is not affiliated with or endorsed by Valve.
