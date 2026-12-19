# Binge Bones TV

A live-only, clock-synchronized television station. GitHub Pages hosts the viewer; the station owner controls programming through GitHub. There is no public editor, on-demand library or viewer-controlled timeline. Videos remain at their original providers.

## Programming from chat

Treat a video link supplied by Ravyn for Binge Bones TV as a request to append it, never as permission to select other programming. Verify the title, exact duration of the particular upload (seconds), and embeddability when possible. Read the current `schedule.json` and its blob SHA before every edit. Preserve all entries and their order. Do not guess an upload's duration; keep uncertain items pending. Use only authorized/reusable uploads.

The schedule is a list of chronological versions. Each version starts at a specific UTC timestamp (`startAt`) and repeats its ordered lineup continuously until the next version begins. To append to an active lineup without disrupting a broadcast, compute the next end-of-cycle boundary using its start timestamp and summed exact runtimes. Create a new version starting at that boundary, copying the old lineup and appending new items in the order supplied. If a version is already waiting to activate, append directly to that upcoming version. If no lineup exists, start a version at the current UTC time. Never remove earlier versions or change their entries as part of an append. Commit the JSON with the current blob SHA to avoid overwriting concurrent changes. Report the result only after the write succeeds.

Each program contains `title`, `duration` in whole seconds, and `kind` (`youtube`, `direct`, or `off`). For YouTube use `videoId`; for direct media use the HTTPS `url`. An off-air interval needs neither. The viewer polls the JSON every 30 seconds; GitHub Pages deployments and caches may add delay. The player joins the current elapsed point of the shared schedule. Browsers may require a tap to begin audio and providers may block embedding, display ads, or remove content.

GitHub Pages public repositories expose the source and program listings; only accounts with repository write permission can change the shared schedule. Do not grant other accounts write permissions or put API keys in these files.
