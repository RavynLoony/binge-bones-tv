# Binge Bones TV

A live-only, clock-synchronized television station. GitHub Pages hosts the viewer. Only the station owner and authorized repository writers can change programming. Videos remain at their original providers.

## Rotation

The current program finishes without interruption. The next program in the queue airs, and the finished program goes to the back. New programs are appended to the back of the current queue in the order supplied. Programs that have already aired can therefore appear ahead of a new addition.

The clock-synchronized viewer reads immutable schedule versions. The queue helper computes the order at the next suitable program boundary and creates or updates a pending version. It allows a five-minute lead for schedule propagation. The viewer polls every 30 seconds and GitHub caching can add delay.

A YouTube player error indicating a missing, private, or non-embeddable video immediately advances the shared broadcast clock and removes that title from future rotations. The Worker records the skip in D1, and maintenance persists the updated schedule to GitHub. Temporary connection errors do not retire a title globally. A title also retires after three distinct, verified, complete airings with zero measured viewers. The three airings need not be consecutive. Unknown, incomplete, stale, or duplicate measurements do not count. A title manually added again starts a new count. When all titles retire, the station goes off air until another title is added.

## Programming from chat

A video link from Ravyn requests that specific title. Verify the original release or episode air year and use the supplied upload's exact duration. Check every new YouTube upload for embedded playback before scheduling it. Use authorized or reusable uploads. Preserve the order in which titles were provided. Do not select extra programming.

Keep `station-add.js`, `station-queue.js` and `station-embed.js` together. Use `node station-add.js --check VIDEO_ID [VIDEO_ID ...]` to check uploads without changing any file. This reads the YouTube embed page with the station's referring origin. A public watch page or HTTP 200 alone is insufficient. Only an explicit positive preview for that exact ID passes. Permissions can change later, and a positive result cannot guarantee playback on every device.

Report blocked uploads by title and ID. A temporary error or an unrecognized response means unverified. Keep both out of the lineup until verified, without retiring existing programs. For a mixed batch, submit the verified programs in the supplied order and identify any left out. Do not substitute another upload.

Read the latest schedule and its GitHub blob SHA before editing. Run the checked addition command below or use `await appendPrograms(schedule, programs)` from `station-queue.js` in Node. This asynchronous helper checks each new YouTube ID and rejects the whole submission if any cannot be verified. Only write a successful result. The helper preserves past versions and the on-air program. Commit the resulting schedule with the current SHA, retrying from the latest version if another writer changed it. Do not append directly to an active version because that changes the clock's position on later cycles.

For a local checkout, `node station-add.js '<program JSON>'` writes the updated schedule. An array of program objects is also accepted. Each program needs `title`, integer `duration` in seconds, and `kind` of `youtube` or `direct`. YouTube entries need `videoId`, and direct entries need an HTTPS `url`. Include the original year in the title and the season and episode when known. The helper prevents duplicate YouTube IDs.

## Maintenance

The viewer service at `binge-bones-live.ravyngranholm.workers.dev` supplies presence and measured airing history. The airing-health workflow is configured to sample the service every five minutes as an HTTP fallback. The Worker also supports Cloudflare scheduled triggers. Check `/monitor-health` for separate `cron` and `http` timestamps. Only a recent `cron` entry confirms the Cloudflare trigger ran. The workflow logs a warning when it has not been verified. GitHub can delay or skip scheduled runs, so this does not guarantee continuous coverage. The maintenance workflow reads its history, persists verified measurements in `airing-records.json`, and schedules retirements at a future program boundary. If the service is unavailable, it keeps programming rather than guessing. GitHub Actions schedules can be delayed, so a retirement may take effect after the third airing.

Run `node --test station-queue.test.js station-live.test.js playback.test.js` to test upload checks, playback, rotation and retirement. The deployed Worker source is in `cloudflare-worker.js`. Its live-clock helper must match `station-live.js`. The maintenance job retries if the branch changes while it is committing.

GitHub Pages public repositories expose source and program listings. Never put API keys in these files.

## Program summaries

The On the Air and Up Next cards use `program-details.json`, keyed by YouTube ID. Summaries link to IMDb when available. Where an IMDb summary could not be verified, a linked alternative source is identified. Keep the catalog current when adding programs.

## Cloudflare authorization

For a local Codex session, this repository includes the Cloudflare MCP server configuration in `.codex/config.toml`. From a trusted local checkout run `codex mcp login cloudflare` and authorize the Cloudflare account in the browser. Grant only the Workers access needed for this station. Restart Codex after authorization. A repository configuration file does not grant access to a hosted ChatGPT session.

For verification, open `https://binge-bones-live.ravyngranholm.workers.dev/monitor-health`. A recent `cron` record proves the Worker scheduled handler ran. The `http` record reflects HTTP calls and can include manual checks. Check the airing-health Actions run history for the fallback schedule. Cloudflare trigger changes can take time to propagate.

## Original release calendar

For every addition, update release-dates.json with a permanent incrementing ID, title, videoIds, original public release date (YYYY-MM-DD) and source URL. Use original episode air dates and original web premieres. Leave unverified dates and sources null. Preserve entries when uploads disappear and attach verified replacements to the same ID.

Start calendar rotation at the next program boundary once Ravyn's chronological input completes the full annual pass and returns to December 18. Record input batch dates separately from release dates. The calendar reaching December 18, an isolated December 18 release, or a backfill cannot trigger the switch. For each month and day keep an independent position by permanent ID. Resume next year at the first unplayed title. Allow the current program to finish, check availability at airtime and retain unavailable titles for replacement. Keep the existing live queue unchanged while collecting dates.
