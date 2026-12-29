# Binge Bones TV

A live-only, clock-synchronized television station. GitHub Pages hosts the viewer. Only the station owner and authorized repository writers can change programming. Videos remain at their original providers.

## Rotation

The current program finishes without interruption. The next program in the queue airs, and the finished program goes to the back. New programs are appended to the back of the current queue in the order supplied. Programs that have already aired can therefore appear ahead of a new addition.

The clock-synchronized viewer reads immutable schedule versions. The queue helper computes the order at the next suitable program boundary and creates or updates a pending version. It allows a five-minute lead for schedule propagation. The viewer polls while powered on and GitHub caching can add delay.

Only a confirmed source failure can advance the shared clock early. A single device report does not remove a title. The Worker records the skip in D1, and maintenance persists the updated schedule to GitHub. Temporary connection errors do not retire a title globally. A title also retires after three distinct, verified, complete airings with zero measured viewers. The three airings need not be consecutive. Unknown, incomplete, stale, or duplicate measurements do not count. A title manually added again starts a new count. When all titles retire, the station goes off air until another title is added.

## Programming from chat

A video link from Ravyn requests that specific title. Verify the original release or episode air year and use the supplied upload's exact duration. Check every new YouTube upload for embedded playback before scheduling it. Use authorized or reusable uploads. Preserve the order in which titles were provided. Do not select extra programming.

Use the checkout with `station-add.js` and the other `station-*.js` helpers together. Use `node station-add.js --check VIDEO_ID [VIDEO_ID ...]` to check uploads without changing any file. This reads the YouTube embed page with the station's referring origin. A public watch page or HTTP 200 alone is insufficient. Only an explicit positive preview for that exact ID plus a matching watch-page metadata check with non-DRM video renditions passes. A positive embed preview alone is not enough: DRM-protected video can show audio/captions with a black picture. Reject any advertised DRM video renditions or age-gated uploads; inconclusive or missing video metadata remains unverified. Never fetch actual media renditions or bypass restrictions. Permissions can change later, and a positive result cannot guarantee playback on every device.

Report blocked uploads by title and ID. A temporary error or an unrecognized response means unverified. Keep both out of the lineup until verified, without retiring existing programs. For a mixed batch, submit the verified programs in the supplied order and identify any left out. Do not substitute another upload.

Every accepted addition goes to **both** the bottom of the rotating queue and the anniversary catalog. Read `schedule.json` and `release-dates.json` from the same latest GitHub commit. Run the command below or use `await prepareProgramming(schedule, catalog, programs)` from `station-queue.js` in Node. It returns `{schedule, catalog}` only after the entire batch passes the embedding and programming checks. The lower-level `appendPrograms` only handles the queue. Never use it alone to publish new programming. Commit both results together in one Git commit against the current head. If the branch changed, reload both and retry. Preserve historical versions and the program on air.

For a local checkout, `node station-add.js '<program JSON>'` updates the two files. An array of program objects is also accepted. Each program needs `title`, integer `duration` in seconds, and `kind` of `youtube` or `direct`. YouTube entries need `videoId`, and direct entries need an HTTPS `url`. Include the original year in the title and the season and episode when known. The helper prevents duplicate YouTube IDs.

Research the **original public date for every addition** before submitting it. An IMDb search result or the batch date is a lead only. Check the exact work against contemporary listings, archives, distributors, broadcast schedules or reliable film and episode references. Check for earlier premieres in other countries. Use the original air date for an episode and the first web premiere for a web work. Supply `releaseDate` (YYYY-MM-DD) and `releaseSource` (evidence URL) together and record `releaseCheckedAt` as an ISO timestamp when researched. If uncertain, omit date and source and supply only the check timestamp. The program still joins the regular queue and its catalog date stays null pending research. For a verified replacement upload supply the existing numeric `workId`. Never infer a replacement from a matching title alone. A known upload keeps its original ID when re-added. These catalog fields stay out of the live schedule.

## Maintenance

The viewer service at `binge-bones-live.ravyngranholm.workers.dev` supplies presence and measured airing history. The airing-health workflow is configured to sample the service every five minutes as an HTTP fallback. The Worker also supports Cloudflare scheduled triggers. Check `/monitor-health` for separate `cron` and `http` timestamps. Only a recent `cron` entry confirms the Cloudflare trigger ran. The workflow logs a warning when it has not been verified. GitHub can delay or skip scheduled runs, so this does not guarantee continuous coverage. The maintenance workflow reads its history, persists verified measurements in `airing-records.json`, and schedules retirements at a future program boundary. If the service is unavailable, it keeps programming rather than guessing. GitHub Actions schedules can be delayed, so a retirement may take effect after the third airing.

Run `node --test station-priority.test.js station-queue.test.js station-live.test.js playback.test.js cloudflare-worker.test.js` to test upload checks, playback, rotation, retirement and recovery from temporary schedule-fetch failures. The deployed Worker source is in `cloudflare-worker.js`. Its live-clock helper must match `station-live.js`. The maintenance job retries if the branch changes while it is committing.

The Worker retries temporary schedule-fetch failures before using a validated snapshot younger than 90 seconds. The snapshot retains published future boundaries; the broadcast clock and confirmed D1 source failures are resolved afresh. A cold or expired cache and permanent upstream HTTP errors still return a service error. Snapshot use is recorded in Worker logs and requires no additional binding.

A D1 outage keeps the independently published broadcast clock running. The Worker applies its last validated confirmed-source snapshot when available and marks source verification unavailable in the live API response. It does not infer new source failures, viewer counts or completed airings. Diagnostics return unavailable until D1 recovers. No paid-plan upgrade is automatic.

The frequent `/history` query covers programs that started within the last 24 hours and reads a bounded range of the minute primary key. Raw samples still retain 30 days; `airing-records.json` preserves older verified airings. Boundary and gap checks still apply, and a missing or interrupted measurement never counts as a complete zero-viewer airing.

GitHub Pages public repositories expose source and program listings. Never put API keys in these files.

## Program summaries

The On the Air and Up Next cards use `program-details.json`, keyed by YouTube ID. Summaries link to IMDb when available. Where an IMDb summary could not be verified, a linked alternative source is identified. Keep the catalog current when adding programs.

## Cloudflare authorization

For a local Codex session, this repository includes the Cloudflare MCP server configuration in `.codex/config.toml`. From a trusted local checkout run `codex mcp login cloudflare` and authorize the Cloudflare account in the browser. Grant only the Workers access needed for this station. Restart Codex after authorization. A repository configuration file does not grant access to a hosted ChatGPT session.

For verification, open `https://binge-bones-live.ravyngranholm.workers.dev/monitor-health`. A recent `cron` record proves the Worker scheduled handler ran. The `http` record reflects HTTP calls and can include manual checks. Check the airing-health Actions run history for the fallback schedule. Cloudflare trigger changes can take time to propagate.

## Original release calendar and anniversary watches

Use `release-dates.json` as the anniversary watch list. Each work has a permanent increasing ID, title, videoIds, original public release date and source URL. Direct media uses directUrls. Use original episode air dates and original web premieres. Never infer a release date from a reupload or input batch. Preserve entries when uploads disappear and attach verified replacements to the same ID.

`node station-add.js --anniversaries` lists sourced matches for today's month and day in America/Los_Angeles. To preview a specific day use `node station-add.js --anniversaries 12-19`. This read-only catalog view includes only uploads in the latest programmed lineup, grouped by work. It does not test availability, change the broadcast or advance any position.

### Active anniversary priority

Ravyn enabled priority on December 21, 2026. There is no annual input prerequisite. Keep explicit input batches in `input-batches.json` separate from evidence of actual release. Neither a batch nor search results establish an anniversary.

The addition command and scheduled maintenance use `station-priority.js` to plan the next 26 hours. Only sourced titles with a positive availability check can receive a priority slot. Recheck upcoming uploads within 30 minutes of airtime when maintenance runs. A three-minute publication window protects imminent starts. Maintenance runs can be delayed. The player still handles source failures at airtime. During an outage the regular playlist continues after the last planned special.

An inconclusive recheck, including a bot-verification page or network error, preserves an already-published priority slot and its original positive-check timestamp. Retry on the next maintenance run without claiming a fresh pass. New slots still require a positive check, and a confirmed block can withdraw an upcoming priority source.

Store one-time airings as `specials` inside the corresponding schedule version. Never duplicate them in the rotating items array. Each event identifies its permanent work, Pacific start date, checked upload and absolute boundary. Preserve completed events as the history for next year's position. When a version changes, carry unstarted events forward and preserve the current slot. The Worker projects these into ordinary clock versions for the viewer and uses the same slots to measure airings.

- Let each program finish, even across midnight. At each boundary use the Los Angeles calendar date at the start of the next slot. Give first priority to still-unplayed, verified anniversary matches for that month and day. Check availability at airtime. Only use uploads Ravyn programmed that are still in the lineup. Keep unavailable works in the catalog. A device-specific failure alone cannot retire a source.
- Give each work at most one anniversary showing per local date, regardless of how many uploads it has. Track an independent position per month and day in permanent ID order. When the day runs out, start next year with the first unplayed work and wrap as needed. Count a showing that crosses midnight against its start date.
- Whenever there is no playable anniversary match left, immediately continue the regular rotation at the next unplayed program. Keep its place during priority showings. Never advance unseen programs in the background. If the next regular program itself gets the anniversary slot, count the one airing for both and move it to the tail as usual. Avoid consecutive repeats when another program is available.
- Continue adding new programs to both lists in the supplied order. Keep the regular queue and its normal rotation in place permanently. Keep the viewer guide, Worker clock and measured airing history synchronized and preserve existing bindings.

### Release follow-up after airing

On each hourly check run `node station-priority.js` for a read-only list of unresolved works with fully measured airings after their last check. Compare against the live history for recent completions missing from the ledger. Verify the upload and complete scheduled interval before following up. Research each work once for the latest qualifying airing, save the evidence or leave the date and source null, and record `checkedAt` even when unresolved. A later completed airing qualifies for another check. Keep daily research running independently. Research only edits the catalog. The normal maintenance job picks up newly verified dates.

## Playback audit

Read `playback-audit.json` before every hourly audit. Keep per-upload check times and evidence across runs. Prioritize uploads in the next 24 hours with no ledger entry, then the remaining active uploads. A metadata result permitting embedding and showing non-DRM video does not verify the picture. Record `verified_picture` only after observing changing visible video frames at multiple offsets. Record blocked testing, bot checks, referrer errors and unavailable visual testing as `unverified`. Inconclusive evidence cannot retire a source. Use the supported maintenance workflow for confirmed source failures and verify the live clock before and after.

Apply these checks to newly approved uploads before programming and disclose any missing visual evidence. Continue batches using the ledger rather than repeatedly starting from the first title. Avoid paid browser runs at scale.

Ravyn explicitly retired `Rrdpce__FlM` (A Christmas Gift, 2022), and `QYlAed4EaPc` (Garfield) is unapproved. Neither upload may enter regular or anniversary programming without Ravyn's explicit approval. Their catalog history remains available for reference.
