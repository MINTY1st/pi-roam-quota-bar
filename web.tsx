// The quota bar on the page: one item in the title bar, the owner's only, with what is left of each of the four quotas.
// Its button opens the details: a popover under it on a desktop, a sheet on a phone.

import { Button, Heading, IconButton, Meter } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	Popover,
	pageHold,
	SheetFrame,
	useHeld,
	useMe,
	useMessages,
	useNarrowViewport,
	usePopup,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useEffect, useState } from "react";
import { messages } from "./messages.ts";
import { type QuotaLevel, type QuotaTrackId, type QuotaTrackView, QuotaView, type QuotaWindowView } from "./own.ts";
import { levelOf } from "./quota.ts";
import styles from "./quota-bar.module.css";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, QuotaBarHold);
});

const READ = ["snapshot"] as const;

/** The catalog's texts in the reader's language. */
function useTexts() {
	return useMessages(messages).t;
}

type QuotaTexts = ReturnType<typeof useTexts>;

type TracksProps = { readonly tracks: readonly QuotaTrackView[] };

/** The item while the server gives an owner the quotas; anyone else holds nothing and sees nothing. */
function QuotaBarHold() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const quotas = useHeld(QuotaView, owner ? {} : undefined, READ);
	if (quotas.kind !== "ready") return null;
	return (
		<TitleBarItem id="minty.quota-bar.summary">
			<Quotas tracks={quotas.held.data.snapshot.tracks} />
		</TitleBarItem>
	);
}

/** The form for the window's width: crossing it closes the details. */
function Quotas({ tracks }: TracksProps) {
	return useNarrowViewport() ? <PhoneQuotas tracks={tracks} /> : <DesktopQuotas tracks={tracks} />;
}

/**
 * The phone's button, and its details in a sheet, which Back closes. The button names no popup of its own, so ⋯ closes
 * before the sheet opens when the item is folded into it.
 */
function PhoneQuotas({ tracks }: TracksProps) {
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
					<Details tracks={tracks} />
				</SheetFrame>
			) : null}
		</>
	);
}

/** The desktop's ring buttons, and their details in a popover under the one pressed. */
function DesktopQuotas({ tracks }: TracksProps) {
	const text = useTexts();
	const popup = usePopup();
	return (
		<Popover.Root popup={popup}>
			<span className={styles.rings}>
				{tracks.map((track) => (
					<Popover.Trigger
						aria-label={spokenTrack(track, text)}
						className={styles.ringButton}
						key={track.id}
						{...stateOf(track)}
					>
						<Ring size={26} track={track} />
					</Popover.Trigger>
				))}
			</span>
			<Popover.Portal>
				<Popover.Positioner align="end" sideOffset={4}>
					<Popover.Popup className={styles.popup}>
						<div className={styles.header}>
							<Popover.Title>{text("title")}</Popover.Title>
							<Popover.Close render={<IconButton aria-label={text("close")} hierarchy="tertiary" />}>
								<CloseIcon />
							</Popover.Close>
						</div>
						<Details tracks={tracks} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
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

/** Where the numbers come from, then a row per quota. */
function Details({ tracks }: TracksProps) {
	const text = useTexts();
	return (
		<div className={styles.details}>
			<p className={styles.quiet}>{text("note")}</p>
			<ul className={styles.tracks}>
				{tracks.map((track) => (
					<TrackRow key={track.id} track={track} />
				))}
			</ul>
		</div>
	);
}

function TrackRow({
	track: { id, source, status, reason, observedAtMs, windows },
}: {
	readonly track: QuotaTrackView;
}) {
	const text = useTexts();
	return (
		<li className={styles.track}>
			<div className={styles.line}>
				<Heading level={3} size={6}>
					{text("trackName", id)}
				</Heading>
				<span className={styles.quiet}>{text("source", source)}</span>
			</div>
			{windows.map((window) => (
				<WindowBar id={id} key={window.kind} window={window} />
			))}
			<div className={`${styles.line} ${styles.quiet}`}>
				{status === "ok" ? null : <span>{text("reason", reason)}</span>}
				{observedAtMs === null ? null : <Age atMs={observedAtMs} />}
			</div>
		</li>
	);
}

/** A bar's colour. */
const SEMANTICS = { ok: "neutral", none: "neutral", warn: "warning", crit: "negative" } as const;

/** A window: what is left as a bar and a number, and when it resets. */
function WindowBar({ id, window }: { readonly id: QuotaTrackId; readonly window: QuotaWindowView }) {
	const text = useTexts();
	const { kind, remainingPercent } = window;
	const left = remainingPercent === null ? text("unknown") : text("percent", remainingPercent);
	return (
		<div>
			<div className={styles.line}>
				<span>{text("windowName", kind)}</span>
				<span>
					{left}
					{MARKS[levelOf(remainingPercent)]}
				</span>
			</div>
			<Meter.Root
				aria-label={text("bar", id, kind)}
				aria-valuenow={remainingPercent ?? undefined}
				aria-valuetext={left}
				role="progressbar"
				semantic={SEMANTICS[levelOf(remainingPercent)]}
				value={remainingPercent ?? 0}
			>
				<Meter.Track>
					<Meter.Indicator />
				</Meter.Track>
			</Meter.Root>
			<div className={styles.quiet}>{resetText(window, text)}</div>
		</div>
	);
}

function resetText({ pastReset, resetsAtMs }: QuotaWindowView, text: QuotaTexts): string {
	if (pastReset) return text("pastReset");
	return resetsAtMs === null ? text("resetUnknown") : text("resets", resetsAtMs);
}

/** How long ago a quota was observed; it goes on counting while the server has nothing new to say. */
function Age({ atMs }: { readonly atMs: number }) {
	const text = useTexts();
	const [nowMs, setNowMs] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNowMs(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	return <span>{text("observed", Math.max(0, Math.floor((Math.max(nowMs, Date.now()) - atMs) / 60_000)))}</span>;
}
