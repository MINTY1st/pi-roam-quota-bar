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
			<Button aria-label={spokenSummary(tracks, text)} hierarchy="tertiary" onClick={() => sheet.open("details")}>
				<span className={styles.dots}>
					{text("compact")}
					{tracks.map(({ id, level }) => (
						<span className={styles.segment} data-quota-level={level} data-quota-track={id} key={id}>
							{DOTS[level]}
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

/** A quota's state on the phone's button: the desktop's mark, else a dot, or a dash where nothing is known. */
const DOTS: Readonly<Record<QuotaLevel, string>> = { ok: "●", none: "–", warn: "!", crit: "!!" };

/** The desktop's button, and its details in a popover under it. */
function DesktopQuotas({ tracks }: TracksProps) {
	const text = useTexts();
	const popup = usePopup();
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger render={<Button aria-label={spokenSummary(tracks, text)} hierarchy="tertiary" />}>
				<span className={styles.summary}>
					{tracks.map((track) => (
						<Segment key={track.id} track={track} />
					))}
				</span>
			</Popover.Trigger>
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

/** Every quota in words, for the button's name: what the marks and colours say too. */
function spokenSummary(tracks: readonly QuotaTrackView[], text: QuotaTexts): string {
	return text(
		"summary",
		tracks.map(({ id, summaryPercent, level, reason }) =>
			summaryPercent === null ? text("spokenUnknown", id, reason) : text("spoken", id, summaryPercent, level),
		),
	);
}

/** The mark of a low quota, beside its colour. */
const MARKS: Readonly<Record<QuotaLevel, string>> = { ok: "", none: "", warn: "!", crit: "!!" };

/** One quota in the desktop's button. */
function Segment({ track: { id, level, summaryPercent } }: { readonly track: QuotaTrackView }) {
	const text = useTexts();
	return (
		<span className={styles.segment} data-quota-level={level} data-quota-track={id}>
			{text("shortName", id)} {summaryPercent === null ? text("unknown") : text("percent", summaryPercent)}
			{MARKS[level]}
		</span>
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
