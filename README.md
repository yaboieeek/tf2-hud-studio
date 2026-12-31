# TF2 HUD Studio - hosted editor

Unofficial fan-made, noncommercial HUD editing tool for Team Fortress 2. This static site contains editor/generator code and licensed Font Awesome/Barlow assets. It does not redistribute Valve retail resource archives, extracted textures/fonts, localization files, screenshots, maps, or music.

## First use

1. In Steam, right-click Team Fortress 2 > Manage > Browse local files to find the game installation folder.
2. Open this site, choose Team Fortress 2 folder, then select the full directory that contains tf, hl2 and platform. This uses read-only browser folder permission in supported browsers, or the standard directory picker fallback.
3. Choose Stock TF2 or one explicitly listed existing HUD folder/VPK under tf/custom. The browser reads only the required assets and never executes configs or scripts. Wait for extraction, then edit your HUD. No prior editor, Node.js or separate setup download is required. Stock and custom designs are saved separately. Use Asset pack to change the source or forget the cached pack.

If browser folder access is blocked, download HUD-Studio-Pack-Generator.zip, extract it, install Node.js 22+ if needed (https://nodejs.org/en/download/), and double-click Generate-Pack.cmd. It finds TF2 or prompts for the folder, then prints a private .hudpack filename. Import that file into the site. Existing compatible packs and the portable-HTML converter remain supported.

Keep asset packs private. Do not upload retail game assets, private designs, or packs to this repository. Only load packs and designs you created or trust. Stock import reads stock resources, not Steam inventory. Existing HUD import reads only the explicitly selected HUD folder or VPK, never runs its scripts and never modifies TF2.

## Editor and export

The hosted version keeps native HUD editing, Screens, schemes, text, media imports, presets, undo and local autosave. Existing HUD import preserves supported selected resource/material/font/localization files and their native settings; script execution, maps, configs, model packs and unrelated mods are excluded. Imported #base inheritance is resolved for editing where possible, and unchanged original source is preserved. Runtime matchmaking, user inventory, in-game 3D models and live gameplay are approximated, not connected to TF2. Native resource edits require retail testing.

More screens groups eighteen native contextual editors under Items, Joining, Classes, Game modes and Match views: Backpack, Crafting, Item pickup, Team/Class picker, Engineer Build/Destroy/Building status, Medic/Target ID, Spy Disguise, Payload, Control Points, PASS Time, Arena, Mann vs. Machine, Spectator/Tournament, Killcam, and Round end/Match summary. Runtime states and inventory are representative local samples; edit real source layers and shared templates. Advanced tools groups source editor panels; Quick Customize stays one click away. The existing resolution picker includes 4K, 16:10, 4:3 and ultrawide; the caption layout check reports partially clipped selectable sample bounds, not a retail validation. Native button actions and artwork use actual direct, nested or GameMenu-owned source fields; Studio edits and exports but never executes them. Re-select the game folder for new stock sample materials. Optional imported speedometer previews only appear when an actual selected HUD includes a compatible native PlayerSpeed material and local frames; no shader execution or game config changes.

Animated artwork imports your own local GIF (supported browsers), numbered PNG/WebP/JPEG frames, or a short local MP4/WebM clip (bounded sampled visual frames, audio ignored), converts to a fixed-rate native VTF animation (2-120 frames, 1-30 FPS, max 1024px per dimension) and exports an AnimatedTexture VMT. Existing selected HUD AnimatedTexture VMT/VTF frames are previewed locally. Use Main Menu Background or an existing native image field; Source runtime panel behavior still requires retail testing. Video is sampled into frames, not played in-game; no audio or game command is executed. Native Main/Pause dragging now retains actual signed sibling pins and shared parent resources; runtime-forced coordinates are labeled. Imported health/ammo visibility controls edit actual supported native panels/alpha animation directives and keep foreground labels independent.

Quick Customize provides native health/ammo/Uber and item quality palettes, combat/chat/TargetID controls, original optional crosshair and native hitmarker overlays, scoped pulse animations, locally discovered imported HUD presets, and four browser-local design snapshots. Engine-owned damage/reticle/target settings remain explicit in-game console options, not automatic cfg changes. Preview effects are representative and should be tested in TF2.

Quick Customize also includes an optional AI assistant: prepare a bounded relevant editor context and local capability-card retrieval, copy the exact prompt to any AI, paste a strict JSON plan, validate and review the diff, then apply as one Undo-able edit. The default route is entirely local, with no API key or provider network access on this hosted build. Copy the disclosed prompt to your preferred AI and paste its validated plan. No local assets, private paths, scripts or game commands are included. The editor cannot browse the web itself or fetch reference art. Use only your own selected local media. Native in-game control buttons are opt-in direct supported TF2 menu actions (e.g. HUD mode, portrait, damage numbers, reload and Advanced Options); not arbitrary live visual editing, injection or automatic configuration.

Export HUD creates one named folder in a ZIP (default MyCustomHud). Close TF2 and back up your previous HUD before installing. The export does not install a map, VScript or autoexec config. The site reads only the game directory you explicitly select, cannot access your Steam account or inventory, and never writes game files.

## Deployment

Serve only this directory as a static site; GitHub Pages project subpaths work because all references are relative. Do not upload the private-assets directory or portable HUD HTML. No backend or API keys are needed.

See NOTICE.txt for rights and attribution. Valve and Team Fortress 2 are trademarks of Valve Corporation; this project is not affiliated with or endorsed by Valve.
