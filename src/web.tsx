// The quota bar on the page: one item in the title bar, the owner's only, with what is left of each of the four quotas.
// Its button opens the details: a popover under it on a desktop, a sheet on a phone.

import { Button, Heading, IconButton, Meter, Switch, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	Popover,
	pageHold,
	SheetFrame,
	useAction,
	useHeld,
	useMe,
	useMessages,
	useNarrowViewport,
	usePopup,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useEffect, useId, useReducer, useState } from "react";
import { levelOf } from "./domain/quota.ts";
import { messages } from "./i18n/messages.ts";
import { type QuotaLevel, type QuotaTrackId, type QuotaTrackView, QuotaView, type QuotaWindowView } from "./own.ts";
import styles from "./web/quota-bar.module.css";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, QuotaBarHold);
});

const READ = ["snapshot", "claudeOAuthEnabled"] as const;

/** The catalog's texts in the reader's language. */
function useTexts() {
	return useMessages(messages).t;
}

type QuotaTexts = ReturnType<typeof useTexts>;

type TracksProps = { readonly tracks: readonly QuotaTrackView[] };

/** Whether Claude's usage is asked, how its last change went, and the change itself. */
type ClaudeOAuthSetting = {
	readonly enabled: boolean;
	readonly pending: boolean;
	readonly failed: boolean;
	readonly onToggle: (enabled: boolean) => void;
};

type QuotasProps = TracksProps & { readonly setting: ClaudeOAuthSetting };

/** The item while the server gives an owner the quotas; anyone else holds nothing and sees nothing. */
function QuotaBarHold() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const quotas = useHeld(QuotaView, owner ? {} : undefined, READ);
	const change = useAction(quotas.kind === "ready" ? quotas.held : undefined);
	if (quotas.kind !== "ready") return null;
	const { data, plain } = quotas.held;
	const setting = {
		enabled: data.claudeOAuthEnabled,
		pending: change.pending,
		failed: change.error !== undefined,
		onToggle: (enabled: boolean) => void change.run((context) => plain.setClaudeOAuth({ enabled }, context)),
	};
	return (
		<TitleBarItem id="minty.quota-bar.summary">
			<Quotas setting={setting} tracks={data.snapshot.tracks} />
		</TitleBarItem>
	);
}

/** The form for the window's width: crossing it closes the details. */
function Quotas(props: QuotasProps) {
	return useNarrowViewport() ? <PhoneQuotas {...props} /> : <DesktopQuotas {...props} />;
}

/**
 * The phone's button, and its details in a sheet, which Back closes. The button names no popup of its own, so ⋯ closes
 * before the sheet opens when the item is folded into it.
 */
function PhoneQuotas({ tracks, setting }: QuotasProps) {
	const text = useTexts();
	const sheet = useSheet();
	return (
		<>
			<Button
				aria-label={text(
					"summary",
					tracks.map((track) => spokenTrack(track, text)),
				)}
				hierarchy="tertiary"
				onClick={() => sheet.open("details")}
			>
				<span className={styles.rings}>
					{tracks.map((track) => (
						<span className={styles.phoneRing} key={track.id} {...stateOf(track)}>
							<Ring size={22} track={track} />
						</span>
					))}
				</span>
			</Button>
			{sheet.isOpen("details") ? (
				<SheetFrame onClose={sheet.close} title={text("title")}>
					<Details setting={setting} tracks={tracks} />
				</SheetFrame>
			) : null}
		</>
	);
}

/**
 * The desktop's ring buttons: a tooltip says more of the one pointed at, and a press opens every quota's details in a
 * popover under it. The popover is Pi Roam's, which takes the page's keys while it is open; a tooltip takes none.
 */
function DesktopQuotas({ tracks, setting }: QuotasProps) {
	const text = useTexts();
	const popup = usePopup();
	const [selected, setSelected] = useState<QuotaTrackId>();
	const [tooltip] = useState(() => Tooltip.createHandle<QuotaTrackId>());
	return (
		<Popover.Root popup={popup}>
			<Tooltip.Provider closeDelay={150} delay={150}>
				<span className={styles.rings}>
					{tracks.map((track) => (
						<Tooltip.Trigger
							aria-label={spokenTrack(track, text)}
							className={styles.ringButton}
							handle={tooltip}
							key={track.id}
							onClick={() => setSelected(track.id)}
							payload={track.id}
							render={<Popover.Trigger />}
							{...stateOf(track)}
						>
							<Ring size={26} track={track} />
						</Tooltip.Trigger>
					))}
				</span>
				<TrackTooltip disabled={popup.open} handle={tooltip} tracks={tracks} />
			</Tooltip.Provider>
			<Popover.Portal>
				<Popover.Positioner align="end" sideOffset={4}>
					<Popover.Popup className={styles.popup}>
						<div className={styles.header}>
							<Popover.Title>{text("title")}</Popover.Title>
							<Popover.Close render={<IconButton aria-label={text("close")} hierarchy="tertiary" />}>
								<CloseIcon />
							</Popover.Close>
						</div>
						<Details selected={selected} setting={setting} tracks={tracks} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type TrackTooltipProps = TracksProps & {
	readonly handle: ReturnType<typeof Tooltip.createHandle<QuotaTrackId>>;
	readonly disabled: boolean;
};

/** The rings' one tooltip, with the quota of the ring it is at. */
function TrackTooltip({ tracks, handle, disabled }: TrackTooltipProps) {
	return (
		<Tooltip.Root disabled={disabled} handle={handle}>
			{({ payload }) => (
				<Tooltip.Portal>
					<Tooltip.Positioner align="end">
						<Tooltip.Popup className={styles.tooltip}>
							{tracks
								.filter(({ id }) => id === payload)
								.map((track) => (
									<TooltipCard key={track.id} track={track} />
								))}
						</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			)}
		</Tooltip.Root>
	);
}

function TooltipCard({ track }: { readonly track: QuotaTrackView }) {
	const nowMs = useNowMs();
	return (
		<div className={styles.track} data-quota-tooltip={track.id}>
			<TrackHead brief nowMs={nowMs} track={track} />
			<TrackBody brief nowMs={nowMs} track={track} />
		</div>
	);
}

/** A quota in words, for its ring's name: what the arc, the badge and the colour say. */
function spokenTrack({ id, summaryPercent, level, reason }: QuotaTrackView, text: QuotaTexts): string {
	return summaryPercent === null ? text("spokenUnknown", id, reason) : text("spoken", id, summaryPercent, level);
}

/** The mark of a low quota, beside its colour. */
const MARKS: Readonly<Record<QuotaLevel, string>> = { ok: "", none: "", warn: "!", crit: "!!" };

/** A quota's state on its ring's element, for the styles and the tests. */
function stateOf({ id, level, status }: QuotaTrackView) {
	return { "data-quota-track": id, "data-quota-level": level, "data-quota-stale": status !== "ok" };
}

/** The ring's radius in its 28 × 28 box, and its length. */
const RADIUS = 12;
const LENGTH = 2 * Math.PI * RADIUS;

/** One quota as a ring around its provider's glyph: what is left as an arc from the top, a badge when that is low. */
function Ring({ track, size }: { readonly track: QuotaTrackView; readonly size: number }) {
	const { id, level, summaryPercent } = track;
	return (
		<svg aria-hidden="true" className={styles.ring} height={size} viewBox="0 0 28 28" width={size}>
			<circle
				className={styles.ringTrack}
				cx="14"
				cy="14"
				data-quota-dashed={level === "none"}
				data-quota-ring-track=""
				r={RADIUS}
			/>
			{/* An arc of no length would still draw its round ends as a dot. */}
			{summaryPercent === null || summaryPercent === 0 ? null : <Arc percent={summaryPercent} />}
			<g transform="translate(7 7)">
				<GlyphPaths id={id} />
			</g>
			<Badge level={level} />
		</svg>
	);
}

function Arc({ percent }: { readonly percent: number }) {
	return (
		<circle
			className={styles.ringArc}
			cx="14"
			cy="14"
			data-quota-arc=""
			data-quota-percent={percent}
			r={RADIUS}
			strokeDasharray={LENGTH.toFixed(2)}
			strokeDashoffset={((LENGTH * (100 - percent)) / 100).toFixed(2)}
			transform="rotate(-90 14 14)"
		/>
	);
}

/** The mark of a low quota at the ring's lower end, so its colour isn't all that tells it: a dot, or `!`. */
function Badge({ level }: { readonly level: QuotaLevel }) {
	if (level !== "warn" && level !== "crit") return null;
	return (
		<g className={styles.badge} data-quota-badge={level}>
			<circle className={styles.badgeHalo} cx="22.5" cy="22.5" r="5.5" />
			<circle className={styles.badgeFill} cx="22.5" cy="22.5" r={level === "crit" ? 4.5 : 2.5} />
			{level === "crit" ? <path className={styles.badgeMark} d="M22.5 20V22.8M22.5 25V25.01" /> : null}
		</g>
	);
}

/** Each provider's glyph in a 14 × 14 box: plain shapes of our own, not the companies' logos. */
const GLYPHS: Readonly<Record<QuotaTrackId, readonly string[]>> = {
	"claude-code": ["M7 1.5L7 12.5", "M1.5 7L12.5 7", "M3.1 3.1L10.9 10.9", "M10.9 3.1L3.1 10.9"],
	"google-agy": ["M2.6 12.3L7 1.7L11.4 12.3", "M4.5 8.6H9.5"],
	"google-gemini-app": [
		"M7 1.2C7.5 4.9 9.1 6.5 12.8 7C9.1 7.5 7.5 9.1 7 12.8C6.5 9.1 4.9 7.5 1.2 7C4.9 6.5 6.5 4.9 7 1.2Z",
	],
	"openai-codex": ["M7 1.6L11.7 4.3V9.7L7 12.4L2.3 9.7V4.3Z"],
};

function GlyphPaths({ id }: { readonly id: QuotaTrackId }) {
	return (
		<g className={styles.glyph} data-quota-glyph={id}>
			{GLYPHS[id].map((path) => (
				<path d={path} key={path} />
			))}
		</g>
	);
}

/** Every quota's row, with the one whose ring was pressed marked, then the setting and where the numbers come from. */
function Details({ tracks, setting, selected }: QuotasProps & { readonly selected?: QuotaTrackId | undefined }) {
	const text = useTexts();
	const nowMs = useNowMs();
	return (
		<div className={styles.details}>
			<ul className={styles.tracks}>
				{tracks.map((track) => (
					<li
						className={styles.track}
						data-quota-detail-track={track.id}
						data-selected={track.id === selected}
						key={track.id}
					>
						<TrackHead nowMs={nowMs} track={track} />
						<TrackBody nowMs={nowMs} track={track} />
					</li>
				))}
			</ul>
			<ClaudeOAuthSwitch {...setting} />
			<p className={styles.quiet}>{text("note")}</p>
		</div>
	);
}

/** The switch of Claude's usage, with what it reads; a change that failed says so in fixed words only. */
function ClaudeOAuthSwitch({ enabled, pending, failed, onToggle }: ClaudeOAuthSetting) {
	const text = useTexts();
	const switchId = useId();
	const hintId = useId();
	return (
		<div className={styles.setting}>
			<div className={styles.settingRow}>
				<div className={styles.settingText}>
					<label className={styles.settingLabel} htmlFor={switchId}>
						{text("claudeOAuthLabel")}
					</label>
					<span className={styles.quiet} id={hintId}>
						{text("claudeOAuthHint")}
					</span>
				</div>
				<Switch.Root
					aria-describedby={hintId}
					checked={enabled}
					data-quota-claude-oauth=""
					disabled={pending}
					id={switchId}
					onCheckedChange={onToggle}
				>
					<Switch.Thumb />
				</Switch.Root>
			</div>
			{failed ? (
				<p className={styles.settingError} role="alert">
					{text("claudeOAuthSaveFailed")}
				</p>
			) : null}
		</div>
	);
}

type TrackProps = {
	readonly track: QuotaTrackView;
	readonly nowMs: number;
	/** In a tooltip: no source, and bars that only decorate. */
	readonly brief?: boolean;
};

/** A quota's name, its source and its age. */
function TrackHead({ track: { id, source, observedAtMs }, nowMs, brief = false }: TrackProps) {
	const text = useTexts();
	const notes = [
		...(brief ? [] : [text("source", source)]),
		...(observedAtMs === null ? [] : [text("observed", wholeMinutes(nowMs - observedAtMs))]),
	];
	return (
		<div className={styles.trackHead}>
			<svg aria-hidden="true" className={styles.headGlyph} height="14" viewBox="0 0 14 14" width="14">
				<GlyphPaths id={id} />
			</svg>
			<Heading level={3} size={6}>
				{text("trackName", id)}
			</Heading>
			<span className={styles.quiet}>{notes.join(" · ")}</span>
		</div>
	);
}

/** A quota's windows, and why it isn't known. */
function TrackBody({ track: { id, status, reason, windows }, nowMs, brief = false }: TrackProps) {
	const text = useTexts();
	return (
		<>
			<div className={styles.windows}>
				{windows.map((window) => (
					<WindowRow brief={brief} id={id} key={window.kind} nowMs={nowMs} window={window} />
				))}
			</div>
			{status === "ok" ? null : <span className={styles.quiet}>{text("reason", reason)}</span>}
		</>
	);
}

type WindowRowProps = {
	readonly id: QuotaTrackId;
	readonly window: QuotaWindowView;
	readonly nowMs: number;
	readonly brief: boolean;
};

/** A window: its name, what is left as a number and a bar, and how long until it resets. */
function WindowRow({ id, window, nowMs, brief }: WindowRowProps) {
	const text = useTexts();
	const { kind, resetsAtMs } = window;
	const reset = window.pastReset || (resetsAtMs !== null && resetsAtMs <= nowMs);
	// What was left before a reset says nothing of what is left since.
	const percent = reset ? null : window.remainingPercent;
	const level = levelOf(percent);
	const left = percent === null ? text("unknown") : text("percent", percent);
	return (
		<div
			className={styles.window}
			data-quota-level={level}
			data-quota-window={kind}
			data-quota-window-state={reset ? "reset" : "open"}
		>
			<span>{text("windowName", kind)}</span>
			<span className={styles.percent}>
				{left}
				{MARKS[level]}
			</span>
			{brief ? (
				<span aria-hidden="true" className={styles.bar}>
					<span className={styles.barFill} data-quota-fill="" style={{ width: `${percent ?? 0}%` }} />
				</span>
			) : (
				<WindowMeter label={text("bar", id, kind)} percent={percent} words={left} />
			)}
			{reset ? (
				<span title={text("pastReset")}>{text("resetShort")}</span>
			) : (
				<ResetIn atMs={resetsAtMs} nowMs={nowMs} />
			)}
		</div>
	);
}

type WindowMeterProps = { readonly label: string; readonly percent: number | null; readonly words: string };

function WindowMeter({ label, percent, words }: WindowMeterProps) {
	return (
		<Meter.Root
			aria-label={label}
			aria-valuenow={percent ?? undefined}
			aria-valuetext={words}
			role="progressbar"
			value={percent ?? 0}
		>
			<Meter.Track className={styles.bar}>
				<Meter.Indicator className={styles.barFill} />
			</Meter.Track>
		</Meter.Root>
	);
}

/** How long until a window resets, with the time itself as its title. */
function ResetIn({ atMs, nowMs }: { readonly atMs: number | null; readonly nowMs: number }) {
	const text = useTexts();
	if (atMs === null) return <span title={text("resetUnknown")}>{text("unknown")}</span>;
	return <span title={text("resets", atMs)}>{text("resetIn", wholeMinutes(atMs - nowMs))}</span>;
}

const wholeMinutes = (spanMs: number) => Math.max(0, Math.floor(spanMs / 60_000));

/** The time now, as of each render and at least twice a minute: ages and resets go on while no news comes. */
function useNowMs(): number {
	const [, tick] = useReducer((ticks: number) => ticks + 1, 0);
	useEffect(() => {
		const timer = setInterval(tick, 30_000);
		return () => clearInterval(timer);
	}, []);
	return Date.now();
}
