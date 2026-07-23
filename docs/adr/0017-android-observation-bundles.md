# ADR 0017: Android Observation Bundles

## Status

Accepted

## Context

An Agent Phone observation currently requires several public Node client requests: accessibility
snapshots for root/viewport and interactive elements, foreground app state, keyboard state, and Android
alert inspection. Device requests are serialized by the same `device:<serial>` execution lock, and the
Android alert read performs another implicit accessibility capture. The consumer therefore pays the
sum of work that the Android backend could safely compose inside one locked request.

A settled interaction has a related duplication. Its quiet-window loop already owns the latest
post-action accessibility capture, but the settled response publishes only a compact diff and tail.
Those data cannot reconstruct a complete final observation, so Agent Phone performs another observation
after `press`, `longpress`, or `fill`.

Returning the full accessibility tree to Agent Phone is not an acceptable shortcut. Android system
chrome such as the clock and notification icons changes independently of the target app and caused false
application-state changes in the consumer prototype. Reimplementing the Android interactive projection
or alert detector in Agent Phone would duplicate backend policy and drift across Android/OEM versions.

ADR 0014 also makes observation publication an authorization decision. An action expires its old ref
frame before dispatch. A partial, truncated, or unsettled post-action result must not accidentally
restore mutation authority merely because some nodes were captured.

The measured prototype record remains
`/tmp/agent-phone-agent-device-020-prototype-result.md`. This ADR records the accepted interface and
invariants rather than copying the experiment or its environment-specific evidence.

## Decision

Add an Android observation module with a small internal interface and two callers:

- a standalone, Node-only `capture.observation()` client method; and
- explicitly requested terminal observations on settled `press`, `longPress`, and `fill` calls.

Both callers produce the same versioned `AndroidObservationBundle` contract. The module owns capture
composition, Android projection, component quality, warning composition, and ref-publication eligibility.
Callers do not assemble bundles from separate command results.

### Surface and routing

`capture.observation()` is a public typed Node client method backed by a descriptor-registered internal
daemon command. The command is read-only, non-recording, non-batchable, and Android-only. Its daemon
request is admitted and serialized once for the selected Android device, then the module performs its
sub-operations while that one device lock is held.

The internal command identity is not projected into the public command catalog. V1 adds no CLI command,
CLI flag, MCP tool or field, batch operation, SkillGym guidance, or command help. Calls targeting iOS,
macOS, Linux, or a non-ADB Android backend that cannot supply the required facts fail through the
standard capability/unsupported error contract.

The Node method exports its option and result types from the package root. No consumer needs a deep
import, raw daemon call, log parsing, or source copy. The method accepts the ordinary Android session and
device selection plus a request timeout. It does not accept a screenshot option.

The terminal interaction option is named `includeObservation`. `includeObservation: true` requires
`settle: true`, is accepted only by the Node option types for `press`, `longPress`, and `fill`, and is
rejected before dispatch when the combination or platform is unsupported. The field is not added to CLI
or MCP schemas. Existing callers that omit it retain their current interaction and compact settle
response behavior.

This is an additive daemon command and optional response field, so ADR 0006 does not require a daemon RPC
protocol version bump. Agent Phone consumes an exact fork package in which client and daemon support land
together; an older daemon may reject the unknown internal command normally.

### Authoritative capture and observation interval

A standalone observation performs one Android observation interval inside the request's device lock:

1. Start one authoritative full Android accessibility capture, foreground app probe, and keyboard probe
   without awaiting one before starting the others.
2. Derive viewport/root facts, the upstream-owned interactive projection, system-surface metadata, and
   alert facts from the same authoritative accessibility capture.
3. Join the three component outcomes and publish one typed bundle.

The full source tree stays internal to agent-device. The public bundle carries only root/viewport
summary, interactive elements, alert facts, capture metadata, and bounded diagnostics. Existing full
snapshot functionality remains available as a separate diagnostic command.

The accessibility capture anchors the interval, but the bundle does not claim an atomic device instant
across accessibility, activity-manager, and input-method subsystems. Timing metadata makes the bounded
interval observable. App and keyboard probes may complete on either side of the accessibility capture.

Android alert absence is a positive observed fact only when a usable authoritative capture was searched
and no candidate was found. In that case the alert value is available `null`. Empty, malformed, unusable,
or relevantly truncated capture evidence cannot claim alert absence.

A system-surface-only capture is not automatically a failure. Permission dialogs, notification shade,
and quick settings remain observable through their alert/system-surface facts and interactive controls.
Status-bar clock and icon drift does not enter the application-facing interactive projection.

V1 reuses the existing helper protocol and capture metadata. It does not add a second helper request or
extend the helper APK wire protocol.

### Closed bundle contract

Every bundle has these top-level fields:

- `schemaVersion: 1` and `platform: 'android'`;
- `completeness: 'complete' | 'partial'`;
- `usability: 'actionable' | 'diagnostic'`;
- `accessibility`, `foregroundApp`, and `keyboard` component results;
- `timing: { durationMs, accessibilityMs, foregroundAppMs, keyboardMs }`; and
- a de-duplicated `warnings` array capped at 20 entries.

The three valid top-level branches are a closed union:

1. complete + actionable: carries `refsGeneration`; accessibility is available and its elements carry
   refs;
2. complete + diagnostic: carries no generation, carries ref-free elements, and has
   `usabilityReason: 'not_settled' | 'ref_publication_failed'`; or
3. partial + diagnostic: carries no generation, carries ref-free diagnostic facts, and has
   `usabilityReason: 'bundle_partial'`.

`partial + actionable` is invalid. A complete standalone observation normally takes branch 1. Branch 2
exists for a fact-complete terminal observation that did not settle and for the rare case where complete
frame publication fails after facts were collected.

Every component is a closed discriminated union:

- `available` carries a complete `value`;
- `degraded` carries a `facts` object containing only observed fields plus a `failure`; and
- `unavailable` carries only a `failure`.

A component failure contains `reason`, `code`, `message`, and optional `hint`, `diagnosticId`, `logPath`,
and `details.timeoutMs`. The closed reason set is `capture_failed`, `capture_timed_out`, `capture_empty`,
`capture_unusable`, `capture_truncated`, `probe_failed`, `probe_timed_out`, and `facts_incomplete`.
Callers classify the reason, never the message.

An available accessibility value contains:

- `root: { rect, nodeCount, windowCount?, systemSurfaceOnly }` from the authoritative full source;
- `viewport: { width, height, orientation }`;
- the flat node facts returned by an interactive-only snapshot, using either ref-bearing actionable
  elements or the same element type with `ref` omitted for diagnostics;
- `alert`, represented as available `AlertInfo`, available observed `null`, or unavailable with one of
  the accessibility failure reasons;
- `truncated: false`; and
- the existing snapshot-quality and Android helper backend/transport/reuse metadata.

A degraded accessibility component may preserve root, viewport, ref-free elements, alert, truncation,
and backend metadata that were actually observed. It cannot claim available alert absence after empty,
unusable, or relevantly truncated evidence. A system-surface-only capture is allowed to be available.

An available foreground-app value requires non-empty `package` and `activity`. Its degraded facts may
carry either value if only one was observed. An available keyboard value requires observed `visible` and
may carry `inputType`, classified type, input-method package, focused package/resource id, and
`inputOwner`; an unparsed visibility result is degraded rather than available `false`.

`completeness: 'complete'` means all three components are available, alert is available, and accessibility
is usable and non-truncated. Any degraded/unavailable required component, unavailable alert, or relevant
truncation yields `partial`.

`usability` is independent of completeness. `actionable` means this bundle published a complete
interactive namespace and therefore carries mutation refs plus `refsGeneration`. `diagnostic` means this
bundle issued no refs; it does not claim that an unrelated ref frame already held by the session was
revoked.

Warnings compose through the shared response builder and never overwrite capture, probe, backend-drift,
settle, or interaction warnings. Raw XML, unbounded node diagnostics, and arbitrary subprocess output do
not enter the bundle. Backend and helper transport/reuse metadata remain visible so remote-ADB
verification can prove the persistent helper path actually ran.

### Ref-frame publication

A standalone observation activates an ADR 0014 complete ref frame only after the whole bundle qualifies
as complete. A partial or complete-diagnostic standalone read issues no refs and does not alter the
pre-existing ref frame: an active older frame remains valid for refs it already issued, while a frame
that entered expired remains expired. The operational capture may still be retained for diagnostics.
Agent Phone applies the stricter consumer rule of clearing its own current observation whenever the new
bundle is not actionable, so it cannot reach an older upstream ref through its opaque ref map.

For a terminal observation, the action's side-effect seam expires the old frame before device dispatch,
exactly as it does today. The settle loop retains its most recent completed accessibility capture. The
terminal path then behaves as follows:

- settled + complete + non-truncated: publish the final interactive tree as a complete frame, return one
  `refsGeneration`, and use that same generation for full elements and compact settle refs;
- unsettled but fact-complete: return a complete diagnostic bundle without refs;
- partial, truncated, sparse, or capture/probe failure: return a partial diagnostic bundle without refs;
- no completed accessibility capture: return unavailable accessibility evidence and no refs.

When `includeObservation` is set, a non-actionable outcome must also suppress refs in the compact settle
diff/tail. It cannot leave a legacy bounded settle frame active while the adjacent terminal bundle says
that no action basis exists. Without `includeObservation`, existing bounded settle-ref publication remains
unchanged.

### Terminal capture reuse

The terminal path does not recapture accessibility after settling. The settle capture pipeline retains
enough Android capture analysis to derive root/viewport, interactive projection, alerts, and metadata
from whichever completed capture becomes final. Foreground-app and keyboard probes start together once
that final capture is selected; their failures degrade the bundle rather than the successful action.

Terminal observation assembly is best-effort. It never changes a successful action into an action error.
Settle stability remains represented by the existing `settled`, quiet-window, wait, timeout, capture,
hint, evidence, and warning fields; the bundle does not reinterpret a compact diff as a full observation.

Agent Phone does not automatically retry a diagnostic terminal outcome. It returns the step as
`unverified` with `after: null`, persists no current actionable observation, and lets the calling agent
decide whether to issue a standalone observation, wait, inspect evidence, or recover the app. Its
existing `OBSERVATION_REQUIRED` state gate rejects another Agent Phone semantic step until then. This is
a consumer workflow gate, not a new daemon-wide prohibition on selector or coordinate interactions.
Existing helper reconnect and transport fallback inside one authoritative capture remain implementation
recovery, not a second product-level observation attempt.

### Timeout and failure policy

Standalone observation's `timeoutMs` is one wall-clock component deadline, defaulting to 10,000 ms. The
authoritative capture, foreground-app probe, and keyboard probe start with the same deadline and
cancellation signal. At the deadline, completed facts are preserved, unfinished operations are cancelled
and classified as `capture_timed_out` or `probe_timed_out`, and the module returns a partial diagnostic
bundle. The descriptor's request envelope is wider than this component deadline and preserves the daemon,
so a component timeout normally resolves as data instead of tripping the outer client timeout.

The terminal path retains the existing settle timeout semantics. After the final settle capture is
selected, foreground-app and keyboard probes run together with a second budget capped at the lesser of
5,000 ms and the requested settle timeout. Their timeout produces a partial diagnostic terminal bundle;
it does not extend indefinitely or fail the successful action.

Caller cancellation, daemon transport loss, or failure before the device/session and component interval
can be established remains a normalized command error. Once the interval starts, ordinary capture/probe
failure and component deadline expiry are bundle outcomes. This matrix is tested with injected clocks and
cancellation; unit tests never wait real time.

The Android keyboard observation path preserves an unknown visibility signal internally. Existing
keyboard command compatibility may continue mapping that signal as it does today, but the new observation
component must report degraded/unavailable rather than convert an unparsed visibility state to `false`.

Partial bundles are valid diagnostic results, not command successes that satisfy the action precondition.
Agent Phone and other callers must branch on the discriminants, not on array length or truthiness.

### Delivery and compatibility

The remote-ADB persistent helper relay remains an independent fork patch. The observation module does not
import or depend on relay implementation details. Standalone and terminal observation development may
land from the upstream main baseline; remote-topology product verification combines those changes with
the relay patch.

Agent Phone consumer changes first land as a reviewable commit that contains no persistent local-tarball
dependency. Before device qualification, the approved scoped package name, exact fork version, registry,
and visibility are fixed in one release-candidate commit. That commit is fully built, including Android
artifacts, and packed once.

A disposable Agent Phone worktree applies the exact consumer commit and installs that exact tarball. All
deterministic, latency, device-contract, remote-ADB, and cleanup qualification is against its recorded
hash. Publication uploads the same tarball without rebuilding or editing metadata, then verifies a clean
registry install and matching integrity. Agent Phone main stays pinned to `agent-device@0.19.3` until that
qualification and publication pass.

Durable adoption applies the verified consumer commit together with an exact user-controlled
scoped/private dependency, optionally through an npm package alias that preserves existing
`agent-device` imports. Rollback reverts the complete adoption commit (consumer code, alias, and lockfile)
to the official 0.19.3 path; a dependency-only rollback is not promised. No GitHub source dependency or
upstream pull request is required.

## Consequences

- Agent Phone can obtain a complete Android observation through one public Node request without
  reproducing Android projection or alert policy.
- Common settled `press`, `longPress`, and `fill` steps can reuse their final accessibility capture and
  avoid a second final observation request on the normal path.
- One deep Android observation module owns component quality, error normalization, warnings, and ref
  eligibility for both entry points.
- The bundle is temporally bounded but not cross-subsystem atomic; consumers receive honest component
  status instead of stronger consistency claims.
- Ref authority becomes stricter for terminal opt-in: any incomplete or unsettled outcome suppresses all
  newly published refs, including compact settle refs.
- Existing snapshot, alert, app-state, keyboard, settle, CLI, MCP, and batch interfaces remain compatible
  for callers that do not opt in.
- Provider Android backends without the required ADB facts are outside v1's supported execution path.
- Screenshot capture remains an explicit extra operation and cannot silently affect bundle completeness
  or latency.

## Alternatives Considered

- **Keep composing existing public requests:** rejected because the device lock serializes them and
  Android alert inspection repeats accessibility capture.
- **Use `batch.run`:** rejected because batch preserves the same sequential command execution and cannot
  share one captured tree or settle frame.
- **Add flags to public `snapshot`:** rejected because it would widen snapshot's return type and project a
  fork-specific Android contract into CLI/MCP surfaces that Agent Phone does not use.
- **Return the full tree and filter in Agent Phone:** rejected because system-chrome drift produced false
  application changes and would make the consumer own OEM-specific policy.
- **Call `alert get` while assembling the bundle:** rejected because Android `alert get` performs another
  implicit snapshot.
- **Return an observation handle:** rejected because handle storage, expiration, generation binding, and
  follow-up reads add lifetime state when the settled response can carry the bounded bundle directly.
- **Always attach terminal observations to settle:** rejected because existing callers should not pay the
  payload/probe cost or receive changed ref-publication semantics without opting in.
- **Automatically retry a diagnostic terminal result:** rejected because it hides an additional expensive
  capture, makes step latency unpredictable, and removes recovery choice from the calling agent.
- **Include screenshots in v1:** rejected because screenshots are separate visual evidence and do not
  contribute structured fact completeness.
- **Make v1 cross-platform or expose CLI/MCP/batch:** rejected because Agent Phone needs only the typed
  Android Node path and other platforms require their own fact and ref-lifetime decisions.

## Validation Required for Implementation

- A public Node client request traverses the daemon route and Android backend under one device lock and
  produces a closed exported bundle without deep imports.
- A standalone observation performs at most one authoritative accessibility capture; foreground-app and
  keyboard probes overlap that interval rather than becoming serial public requests.
- One capture fixture derives viewport/root summary, the interactive projection, and alerts while keeping
  clock/notification drift out of application elements.
- Normal app, permission dialog, keyboard visible/hidden/unknown, rotation, quick settings, empty,
  malformed, system-surface-only, truncated, timeout, and component-failure cases exercise the public
  discriminants.
- Available alert `null` is emitted only after a usable negative capture; unusable or truncated negative
  evidence makes the alert unavailable.
- Complete standalone observations activate one complete frame. Every diagnostic standalone result is
  ref-free and preserves the pre-existing frame state; a terminal diagnostic starts from the action's
  expired frame and leaves mutation admission closed.
- `press`, `longPress`, and `fill` with terminal observation reuse the settle loop's final accessibility
  capture and issue no additional accessibility capture.
- Settled complete terminal bundles activate one complete frame. Unsettled, partial, truncated, stalled,
  and failed outcomes suppress both full and compact settle refs while preserving typed evidence.
- Legacy interactions without terminal opt-in retain current response and bounded settle-ref behavior.
- iOS/macOS, unsupported Android providers, invalid option combinations, and raw daemon failures use the
  standard capability/error system.
- Agent Phone's existing public seam proves one request for warm observation and one settled interaction
  request for the common press step, with no automatic retry after a diagnostic terminal result.
- Fixed API 34 device evidence meets the accepted observe and press latency budgets and passes the full
  seven-scenario Agent Phone contract while proving Android helper backend/version, persistent-session
  reuse through remote ADB, recovery, and cleanup.
